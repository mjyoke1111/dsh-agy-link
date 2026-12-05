import { GLOBAL_CSS } from './global-css.ts';

export function injectGlobalStyles(): void {
	if (typeof document === 'undefined') return;
	const styleId = 'dsh-agy-link-global-css';
	const existing = document.getElementById(styleId);
	if (existing !== null) {
		if (existing.textContent !== GLOBAL_CSS) existing.textContent = GLOBAL_CSS;
		return;
	}
	const st = document.createElement('style');
	st.id = styleId;
	st.textContent = GLOBAL_CSS;
	(document.head ?? document.documentElement)?.appendChild(st);
}

const inlineFlex = { display: 'inline-flex', alignItems: 'center' };
const badgeBase = { ...inlineFlex, gap: '4px', padding: '2px 8px', borderRadius: '5px', fontSize: '11px', fontWeight: 700 };
const badge = (k: string, extra?: Record<string, unknown>) => ({
	...badgeBase, background: `var(--agy-badge-${k}-bg)`, color: `var(--agy-badge-${k}-text)`, border: `1px solid var(--agy-badge-${k}-border)`, ...extra,
});
const cardBase = {
	background: 'var(--agy-bg-card)', border: '1px solid var(--agy-border-card)', borderRadius: '8px',
	padding: '10px 14px', marginBottom: '8px', color: 'var(--agy-text-primary)', boxShadow: 'var(--agy-shadow-card)', transition: 'border-color 0.12s ease',
};
const btnBase = {
	...inlineFlex, justifyContent: 'center', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0,
};
const btnNeutral = { ...btnBase, border: '1px solid var(--agy-border-btn)', background: 'var(--agy-bg-btn)', color: 'var(--agy-text-btn)' };
const btnAccent = { ...btnBase, border: '1px solid var(--agy-border-btn-primary)', background: 'var(--agy-bg-btn-primary)', color: 'var(--agy-text-btn-primary)', fontWeight: 700 };
const segBase = { padding: '3px 9px', borderRadius: '4px', border: 'none', cursor: 'pointer', fontSize: '11.5px', whiteSpace: 'nowrap', flexShrink: 0 };
const tabBase = {
	flex: '1 1 auto', ...inlineFlex, justifyContent: 'center', gap: '6px', padding: '6px 10px',
	borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '12px', whiteSpace: 'nowrap', transition: 'background 0.14s ease, color 0.14s ease',
};
const rowBetween = { display: 'flex', alignItems: 'center', justifyContent: 'space-between' };

export const S: Record<string, Record<string, unknown>> = {
	container: { lineHeight: 1.5, fontSize: '13px', fontFamily: 'var(--agy-font-family)', color: 'var(--agy-text-primary)' },
	headerCard: {
		...rowBetween, flexWrap: 'wrap', gap: '8px', padding: '10px 14px', background: 'var(--agy-bg-header)',
		border: '1px solid var(--agy-border-card)', borderRadius: '8px', marginBottom: '10px', color: 'var(--agy-text-primary)', boxShadow: 'var(--agy-shadow-card)',
	},
	badgePrimary: badge('primary'),
	badgeTag: badge('tag', { padding: '2px 7px', fontWeight: 600 }),
	badgeReady: badge('ready'),
	badgeUnready: badge('unready'),
	card: { ...cardBase },
	cardPrimary: { ...cardBase },
	quotaBox: { background: 'var(--agy-bg-box)', border: '1px solid var(--agy-border-box)', borderRadius: '7px', padding: '6px 8px', marginTop: '6px' },
	progressBarBg: { flex: '1', height: '6px', borderRadius: '3px', background: 'var(--agy-bg-progress-track)', border: '1px solid var(--agy-border-box)', overflow: 'hidden', margin: '0 8px' },
	btn: { ...btnNeutral, padding: '5px 12px' },
	btnPrimary: { ...btnAccent, padding: '5px 13px', boxShadow: '0 2px 6px rgba(37, 99, 235, 0.35)' },
	btnDanger: { ...btnBase, padding: '4px 9px', border: '1px solid var(--agy-danger-border)', background: 'var(--agy-danger-bg)', color: 'var(--agy-danger-text)', fontSize: '11px' },
	btnSm: { ...btnNeutral, padding: '4px 9px', borderRadius: '5px', fontSize: '11.5px' },
	btnSmPrimary: { ...btnAccent, padding: '4px 9px', borderRadius: '5px', fontSize: '11.5px' },
	segGroup: { display: 'inline-flex', flexWrap: 'wrap', maxWidth: '100%', background: 'var(--agy-seg-group-bg)', borderRadius: '7px', padding: '3px', border: '1px solid var(--agy-seg-group-border)', flexShrink: 0, whiteSpace: 'nowrap' },
	segBtn: { ...segBase, background: 'transparent', color: 'var(--agy-seg-btn-text)', fontWeight: 600 },
	segBtnActive: { ...segBase, background: 'var(--agy-seg-btn-active-bg)', color: 'var(--agy-seg-btn-active-text)', fontWeight: 700, boxShadow: '0 2px 4px rgba(37, 99, 235, 0.4)' },
	input: { flex: '1', padding: '7px 12px', borderRadius: '6px', border: '1.5px solid var(--agy-border-input)', background: 'var(--agy-bg-input)', color: 'var(--agy-text-primary)', fontSize: '12.5px', outline: 'none' },
	muted: { color: 'var(--agy-text-tertiary)', fontSize: '11.5px' },
	mutedLine: { color: 'var(--agy-text-tertiary)', fontSize: '11.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
	cfgRowRight: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: '6px', minWidth: 0, flex: '0 0 auto' },
	select: {
		appearance: 'none', WebkitAppearance: 'none', height: '28px', padding: '0 22px 0 8px', borderRadius: '6px',
		border: '1px solid var(--agy-border-btn)', backgroundColor: 'var(--agy-bg-input)', color: 'var(--agy-text-primary)',
		fontFamily: 'inherit', fontSize: '11.5px', fontWeight: 600, cursor: 'pointer', minWidth: '104px', maxWidth: '190px', textOverflow: 'ellipsis',
		backgroundImage: 'linear-gradient(45deg, transparent 50%, var(--agy-text-tertiary) 50%), linear-gradient(135deg, var(--agy-text-tertiary) 50%, transparent 50%)',
		backgroundPosition: 'calc(100% - 13px) calc(50% + 1px), calc(100% - 9px) calc(50% + 1px)',
		backgroundSize: '4px 4px, 4px 4px', backgroundRepeat: 'no-repeat',
	},
	noticeBanner: { ...rowBetween, padding: '10px 14px', borderRadius: '8px', marginBottom: '12px', fontSize: '12.5px', fontWeight: 500 },
	authModal: { background: 'var(--agy-auth-box-bg)', border: '1.5px solid var(--agy-auth-box-border)', borderRadius: '10px', padding: '14px 16px', marginBottom: '14px', color: 'var(--agy-text-primary)' },
	tabBar: { display: 'flex', alignItems: 'center', gap: '4px', padding: '4px', marginBottom: '12px', background: 'var(--agy-seg-group-bg)', border: '1px solid var(--agy-seg-group-border)', borderRadius: '9px', flexWrap: 'wrap' },
	tabBtn: { ...tabBase, background: 'transparent', color: 'var(--agy-text-secondary)', fontWeight: 600 },
	tabBtnActive: { ...tabBase, background: 'var(--agy-seg-btn-active-bg)', color: 'var(--agy-seg-btn-active-text)', fontWeight: 700, boxShadow: '0 2px 5px rgba(37, 99, 235, 0.28)' },
	tabCount: { ...inlineFlex, justifyContent: 'center', minWidth: '17px', height: '16px', padding: '0 5px', borderRadius: '999px', fontSize: '10.5px', fontWeight: 700, background: 'rgba(127, 127, 127, 0.18)', color: 'inherit' },
	sectionCard: { background: 'var(--agy-bg-card)', border: '1px solid var(--agy-border-card)', borderRadius: '9px', padding: '12px 14px', boxShadow: 'var(--agy-shadow-card)', display: 'flex', flexDirection: 'column', gap: '10px' },
	sectionCardHead: { ...rowBetween, gap: '8px', paddingBottom: '7px', borderBottom: '1px solid var(--agy-border-divider)' },
	sectionCardTitle: { fontSize: '12.5px', fontWeight: 700, color: 'var(--agy-text-primary)', letterSpacing: '0.01em', whiteSpace: 'nowrap' },
};
