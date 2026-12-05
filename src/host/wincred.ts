import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from '../common/config.ts'
import { statSafe } from '../common/fast-io.ts'

const IS_WIN = process.platform === 'win32'
const CRED_INTEROP = `using System;using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]public struct CREDENTIAL{public int Flags;public int Type;public string TargetName;public string Comment;public long LastWritten;public int CredentialBlobSize;public IntPtr CredentialBlob;public int Persist;public int AttributeCount;public IntPtr Attributes;public string TargetAlias;public string UserName;}`
const CRED_IMPORTS = `[DllImport("advapi32.dll",SetLastError=true,CharSet=CharSet.Unicode)]public static extern bool CredWrite([In] ref CREDENTIAL c,[In] uint f);
[DllImport("advapi32.dll",SetLastError=true,CharSet=CharSet.Unicode)]public static extern bool CredRead(string t,int ty,int f,out IntPtr p);
[DllImport("advapi32.dll",SetLastError=true,CharSet=CharSet.Unicode)]public static extern bool CredDelete(string t,int ty,int f);
[DllImport("advapi32.dll",SetLastError=true)]public static extern void CredFree(IntPtr p);`
const WIN_CRED_CS_SRC = `${CRED_INTEROP}
public static class WinCredCli{
${CRED_IMPORTS}
public static int Main(string[] args){
if(args.Length<2)return 2;string a=args[0],t=args[1],u=args.Length>2?args[2]:"antigravity";
if(a=="read"){IntPtr p;if(!CredRead(t,1,0,out p))return 0;try{var c=(CREDENTIAL)Marshal.PtrToStructure(p,typeof(CREDENTIAL));byte[] b=new byte[c.CredentialBlobSize];if(c.CredentialBlobSize>0&&c.CredentialBlob!=IntPtr.Zero)Marshal.Copy(c.CredentialBlob,b,0,c.CredentialBlobSize);Console.Out.Write(Convert.ToBase64String(b));}finally{CredFree(p);}return 0;}
if(a=="write"){byte[] s=Convert.FromBase64String(Console.In.ReadToEnd().Trim());var c=new CREDENTIAL{Type=1,TargetName=t,UserName=u,Persist=2,CredentialBlobSize=s.Length};IntPtr p=Marshal.AllocHGlobal(s.Length);Marshal.Copy(s,0,p,s.Length);c.CredentialBlob=p;bool ok;try{ok=CredWrite(ref c,0);}finally{Marshal.FreeHGlobal(p);}Console.Out.Write(ok?"True":"False");return ok?0:1;}
if(a=="delete"){Console.Out.Write(CredDelete(t,1,0)?"True":"False");return 0;}
return 2;}}`
const WIN_CRED_SCRIPT = `param($target,$user,$action)
$sig = @'
${CRED_INTEROP}
public class WinCred{
${CRED_IMPORTS}
public static bool Write(string t,string u,byte[] s){var c=new CREDENTIAL{Type=1,TargetName=t,UserName=u,Persist=2,CredentialBlobSize=s.Length};IntPtr p=Marshal.AllocHGlobal(s.Length);Marshal.Copy(s,0,p,s.Length);c.CredentialBlob=p;try{return CredWrite(ref c,0);}finally{Marshal.FreeHGlobal(p);}}
public static byte[] Read(string t){IntPtr p;if(!CredRead(t,1,0,out p))return null;try{var c=(CREDENTIAL)Marshal.PtrToStructure(p,typeof(CREDENTIAL));byte[] b=new byte[c.CredentialBlobSize];if(c.CredentialBlobSize>0&&c.CredentialBlob!=IntPtr.Zero)Marshal.Copy(c.CredentialBlob,b,0,c.CredentialBlobSize);return b;}finally{CredFree(p);}}
public static bool Delete(string t){return CredDelete(t,1,0);}}
'@
Add-Type -TypeDefinition $sig -ErrorAction Stop
if($action -eq "write"){[Console]::Out.Write([WinCred]::Write($target,$user,[System.Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())))}
elseif($action -eq "read"){$b=[WinCred]::Read($target);if($b -ne $null){[Console]::Out.Write([System.Convert]::ToBase64String($b))}}
elseif($action -eq "delete"){[Console]::Out.Write([WinCred]::Delete($target))}`

const WIN_CRED_HASH = createHash('sha256').update(WIN_CRED_CS_SRC).digest('hex').slice(0, 8), HELPER_RETRY_MS = 60_000
let helperDisabled = false, cachedHelperPath: string | null = null, helperRetryAfter = 0
let cachedWinCredRaw: { target: string; val: string | null; time: number } | null = null

function findCscExe(): string | null {
  const win = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows'
  for (const arch of ['Framework64', 'Framework']) {
    const c = join(win, 'Microsoft.NET', arch, 'v4.0.30319', 'csc.exe')
    if (statSafe(c)?.isFile()) return c
  }
  return null
}

function ensureWinCredHelper(): string | null {
  if (!IS_WIN || helperDisabled) return null
  if (cachedHelperPath && statSafe(cachedHelperPath)?.isFile()) return cachedHelperPath
  const csc = findCscExe()
  if (!csc) { helperDisabled = true; return null }
  const binDir = join(stateDir(), 'bin'), finalExe = join(binDir, `wincred-v1-${WIN_CRED_HASH}.exe`)
  if (statSafe(finalExe)?.isFile()) { cachedHelperPath = finalExe; return finalExe }
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, tmpCs = join(binDir, `wincred-${stamp}.cs`), tmpExe = join(binDir, `wincred-${stamp}.exe`)
  try {
    mkdirSync(binDir, { recursive: true })
    writeFileSync(tmpCs, WIN_CRED_CS_SRC, 'utf8')
    execFileSync(csc, ['/nologo', '/optimize+', '/target:exe', `/out:${tmpExe}`, tmpCs], { timeout: 20_000, windowsHide: true, stdio: 'ignore' })
    try { renameSync(tmpExe, finalExe) } catch { if (!statSafe(finalExe)?.isFile()) throw new Error('failed to finalize wincred helper') }
    return (cachedHelperPath = finalExe)
  } catch { helperDisabled = true; return null }
  finally { try { rmSync(tmpCs, { force: true }) } catch {}; try { rmSync(tmpExe, { force: true }) } catch {} }
}

function runWinCred(target: string, user: string, action: 'read' | 'write' | 'delete', payload = ''): string {
  const timeout = action === 'write' ? 30_000 : 8000, helper = Date.now() >= helperRetryAfter ? ensureWinCredHelper() : null
  const opts = { encoding: 'utf8' as const, timeout, windowsHide: true, input: action === 'write' ? payload : undefined, stdio: [action === 'write' ? 'pipe' : 'ignore', 'pipe', 'ignore'] as ['pipe' | 'ignore', 'pipe', 'ignore'] }
  if (helper) {
    try { return execFileSync(helper, action === 'write' ? [action, target, user] : [action, target], opts).trim() }
    catch { helperRetryAfter = Date.now() + HELPER_RETRY_MS }
  }
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `& { ${WIN_CRED_SCRIPT} }`, target, user, action], opts).trim()
}

const execFileUtf8 = (file: string, args: readonly string[], timeout: number): Promise<string> =>
  new Promise((res, rej) => execFile(file, [...args], { encoding: 'utf8', timeout, windowsHide: true }, (e, out) => (e ? rej(e) : res((out ?? '').trim()))))

async function runWinCredReadAsync(target: string): Promise<string> {
  const helper = Date.now() >= helperRetryAfter ? ensureWinCredHelper() : null
  if (helper) { try { return await execFileUtf8(helper, ['read', target], 8000) } catch { helperRetryAfter = Date.now() + HELPER_RETRY_MS } }
  return execFileUtf8('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `& { ${WIN_CRED_SCRIPT} }`, target, 'antigravity', 'read'], 8000)
}

export const invalidateWindowsCredentialCache = (): void => { cachedWinCredRaw = null }

export function readWindowsCredentialRaw(target = 'gemini:antigravity', maxAgeMs = 2500): string | null {
  if (!IS_WIN) return null
  const now = Date.now()
  if (cachedWinCredRaw && cachedWinCredRaw.target === target && now - cachedWinCredRaw.time < maxAgeMs) return cachedWinCredRaw.val
  try { const out = runWinCred(target, 'antigravity', 'read'), val = out ? Buffer.from(out, 'base64').toString('utf8') : null; cachedWinCredRaw = { target, val, time: now }; return val } catch { return null }
}

export async function readWindowsCredentialRawAsync(target = 'gemini:antigravity', maxAgeMs = 2500): Promise<string | null> {
  if (!IS_WIN) return null
  const now = Date.now()
  if (cachedWinCredRaw && cachedWinCredRaw.target === target && now - cachedWinCredRaw.time < maxAgeMs) return cachedWinCredRaw.val
  try { const out = await runWinCredReadAsync(target), val = out ? Buffer.from(out, 'base64').toString('utf8') : null; cachedWinCredRaw = { target, val, time: Date.now() }; return val } catch { return null }
}

export function writeWindowsCredentialRaw(secret: string, target = 'gemini:antigravity', userName = 'antigravity'): boolean {
  if (!IS_WIN) return false
  try { const ok = runWinCred(target, userName, 'write', Buffer.from(secret, 'utf8').toString('base64')).toLowerCase() === 'true'; cachedWinCredRaw = null; return ok } catch { return false }
}

export function deleteWindowsCredentialRaw(target = 'gemini:antigravity'): boolean {
  if (!IS_WIN) return false
  try { const ok = runWinCred(target, 'antigravity', 'delete').toLowerCase() === 'true'; cachedWinCredRaw = null; return ok } catch { return false }
}

export { detectSystemProxy, invalidateProxyCache, parseMacScutilProxy, parseWindowsProxyServer } from '../runtime/net/system-proxy.ts'
