/**
 * Every glyph in the interface is drawn here as inline SVG geometry — no icon
 * fonts, no image assets. Each entry returns the *inner* markup of a 24x24
 * viewBox so callers can wrap it however they like.
 */

const P = (d, extra = '') => `<path d="${d}" ${extra}/>`;

export const ICON = {
  // --- vitals -------------------------------------------------------------
  health: P('M12 21 3.6 12.6a5.2 5.2 0 0 1 7.4-7.3l1 1 1-1a5.2 5.2 0 0 1 7.4 7.3Z'),
  armor: P('M12 2 4 5v6.5c0 5 3.4 9 8 10.5 4.6-1.5 8-5.5 8-10.5V5Z')
    + P('M12 6.5v11', 'stroke="currentColor" stroke-width="1.1" fill="none" opacity=".55"'),
  stamina: P('M13.4 2 4 13.6h5.6L8.9 22 20 9.6h-6.2Z'),
  ram: P('M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Zm2 4v8h6V8Z')
    + P('M9 1.5h1.6V4H9ZM13.4 1.5H15V4h-1.6ZM9 20h1.6v2.5H9ZM13.4 20H15v2.5h-1.6ZM1.5 9H4v1.6H1.5ZM1.5 13.4H4V15H1.5ZM20 9h2.5v1.6H20ZM20 13.4h2.5V15H20Z'),

  // --- combat -------------------------------------------------------------
  pistol: P('M3 8h13l1.6 3H21v2.4h-4l-1.4 2.2h-2.9L11 13.6H8.6L7 19H4.2l1.5-5.4H3Z'),
  rifle: P('M2 9h15l1-2h4v3.4h-3.2L18 13h-3.4l-.9 2.4h-2.6L10 13H7.6l-.9 5.6H3.9l1-5.6H2Z'),
  shotgun: P('M2 8.6h16.4L22 7v4.4l-3.4 1.2H14l-.9 2.2h-2.8L9.4 12.6H6.8L5.6 18.4H2.9l1.2-5.8H2Z'),
  blade: P('M20.6 2.2 8.9 14l1.4 1.4L22 3.7ZM7.6 15.3 3 20l1 1 4.7-4.6Z')
    + P('M9.6 12.6l2 2', 'stroke="currentColor" stroke-width="2.4"'),
  grenade: P('M12 6.4a6.6 6.6 0 1 1 0 13.2 6.6 6.6 0 0 1 0-13.2Zm-2.2-4h4.4v2.2h-4.4Zm7 .4 1.7 1.7-2.3 2.3-1.7-1.7Z'),

  // --- gear ---------------------------------------------------------------
  chip: P('M6 6h12v12H6Z') + P('M9.4 9.4h5.2v5.2H9.4Z', 'opacity=".45"')
    + P('M8.6 2h1.6v3H8.6ZM13.8 2h1.6v3h-1.6ZM8.6 19h1.6v3H8.6ZM13.8 19h1.6v3h-1.6ZM2 8.6h3v1.6H2ZM2 13.8h3v1.6H2ZM19 8.6h3v1.6h-3ZM19 13.8h3v1.6h-3Z'),
  optic: P('M12 4c5 0 9 4.4 9 8s-4 8-9 8-9-4.4-9-8 4-8 9-8Zm0 3.6a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8Z')
    + P('M12 9.6a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8Z'),
  med: P('M9.4 3h5.2v6.4H21v5.2h-6.4V21H9.4v-6.4H3V9.4h6.4Z'),
  shard: P('M12 1.6 21 7v10l-9 5.4L3 17V7Z', 'opacity=".28"')
    + P('M12 5.2 17.6 8.6v6.8L12 18.8 6.4 15.4V8.6Z'),
  cloth: P('M8.6 2 12 5.2 15.4 2 21 5.4l-2.6 4.4-1.8-1V22H7.4V8.8l-1.8 1L3 5.4Z'),
  junk: P('M4 8h16l-1.6 13H5.6Z') + P('M8.4 3h7.2v3.2H8.4Z'),
  ammo: P('M9 2h6v7l1.4 3v10H7.6V12L9 9Z') + P('M9.6 12.8h4.8v6.4H9.6Z', 'opacity=".4"'),

  // --- ui / status --------------------------------------------------------
  scan: P('M3 3h7v2.4H5.4V10H3ZM14 3h7v7h-2.4V5.4H14ZM3 14h2.4v4.6H10V21H3ZM18.6 14H21v7h-7v-2.4h4.6Z')
    + P('M3 11.4h18v1.6H3Z', 'opacity=".7"'),
  quest: P('M5 2h9.6L19 6.4V22H5Z', 'opacity=".22"')
    + P('M5 2h9.6L19 6.4V22H5Zm2.6 6.4h8.8M7.6 12h8.8M7.6 15.6h5.6', 'fill="none" stroke="currentColor" stroke-width="1.6"'),
  xp: P('M12 2 14.9 8.6 22 9.5l-5.2 4.8 1.4 7L12 17.9 5.8 21.3l1.4-7L2 9.5l7.1-.9Z'),
  level: P('M12 2 22 12l-4 0v10H6V12H2Z'),
  warn: P('M12 2 23 21H1Z', 'opacity=".25"')
    + P('M12 2 23 21H1Zm-1.1 6.6h2.2v6.6h-2.2Zm0 8.4h2.2v2.2h-2.2Z'),
  skull: P('M12 2c5 0 8.4 3.4 8.4 8.2 0 3-1.4 4.6-2.6 5.6V21h-3v-2.6h-1.6V21h-2.4v-2.6H9.2V21h-3v-5.2C5 14.8 3.6 13.2 3.6 10.2 3.6 5.4 7 2 12 2ZM8.6 8.6a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4Zm6.8 0a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4Z'),
  hack: P('M4 3h6v2.2H6.2v3.4H4Zm10 0h6v5.6h-2.2V5.2H14Z')
    + P('M7 10.6h10v3H7Z') + P('M4 15.4h2.2v3.4H10V21H4Zm13.8 0H20V21h-6v-2.2h3.8Z'),
  lock: P('M7 10V7.6a5 5 0 0 1 10 0V10h1.8v11H5.2V10Zm2.4 0h5.2V7.6a2.6 2.6 0 0 0-5.2 0Z'),
  eddie: P('M12 2 3 7v10l9 5 9-5V7Z', 'opacity=".25"')
    + P('M15.4 8.6a4.6 4.6 0 1 0 0 6.8l1.6 1.7a7 7 0 1 1 0-10.2ZM7.6 10.8h6.2V12H7.6Zm0 2.2h6.2v1.2H7.6Z'),
  arrow: P('M12 2 21 21 12 16.6 3 21Z'),
  chev: P('M8 4 16 12 8 20Z'),
  time: P('M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm-1.1 4.4v6.6l5 3 1.1-1.9-3.9-2.3V6.4Z'),
  net: P('M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm0 2.2c-1.6 0-3.4 3-3.6 6.7h7.2C15.4 7.2 13.6 4.2 12 4.2ZM4.3 10.9h2.3c.1-2.6 1-4.9 2-6.2a7.9 7.9 0 0 0-4.3 6.2Zm11.1 0h2.3a7.9 7.9 0 0 0-4.3-6.2c1 1.3 1.9 3.6 2 6.2Zm-11.1 2.2a7.9 7.9 0 0 0 4.3 6.2c-1-1.3-1.9-3.6-2-6.2Zm4.1 0c.2 3.7 2 6.7 3.6 6.7s3.4-3 3.6-6.7Zm9.3 0h-2.3c-.1 2.6-1 4.9-2 6.2a7.9 7.9 0 0 0 4.3-6.2Z'),
  bolt: P('M13.4 2 4 13.6h5.6L8.9 22 20 9.6h-6.2Z'),
  cross: P('M5 5 19 19M19 5 5 19', 'fill="none" stroke="currentColor" stroke-width="2.6"'),
};

/**
 * Wrap icon geometry in a sized <svg>. `cls` lets callers colour it via CSS.
 */
export function icon(name, cls = 'ic', size = 16) {
  const body = ICON[name] || ICON.chip;
  return `<svg class="${cls}" viewBox="0 0 24 24" width="${size}" height="${size}" `
    + `fill="currentColor" aria-hidden="true">${body}</svg>`;
}
