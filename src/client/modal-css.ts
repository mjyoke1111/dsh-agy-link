export const MODAL_CSS = `
.agy-modal-backdrop { position: fixed; inset: 0; z-index: 9999; background: var(--agy-modal-backdrop); overscroll-behavior: contain; display: flex; align-items: flex-start; justify-content: center; padding: clamp(20px, 6vh, 48px) 16px 20px; box-sizing: border-box; }
.agy-modal-scrim { position: absolute; inset: 0; z-index: 0; }
html.agy-modal-open [data-conversation-scroll] { overflow: hidden !important; overscroll-behavior: contain; }
html.agy-modal-open,
html.agy-modal-open body { overflow: hidden !important; overscroll-behavior: none; }
.agy-modal-panel { position: relative; z-index: 1; width: 100%; max-width: 640px; max-height: min(820px, calc(100vh - 68px)); background: var(--agy-bg-panel); border: 1px solid var(--agy-border-card); border-radius: 14px; box-shadow: var(--agy-shadow-modal); display: flex; flex-direction: column; overflow: hidden; color: var(--agy-text-primary); font-family: var(--agy-font-family); }
.agy-modal-body { scrollbar-gutter: stable; overflow-anchor: none; }
html.agy-scrolling :is(.agy-modal-panel, .agy-console) :is(.agy-spinner, .agy-shimmer-track::after, .agy-progress-fill, .agy-card-hover, .agy-btn, .agy-toggle, .agy-pulse-dot) { animation-play-state: paused !important; transition: none !important; }
`
