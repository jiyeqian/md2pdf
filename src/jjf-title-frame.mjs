// Ornaments measured from the recent title sheets. The same lozenge-and-dot
// repeats along all four sides, while the four corners use a curved lozenge.
export function jjfTitleFrame(compact = false) {
  const columns = compact ? 11 : 13;
  const rows = 5;
  const width = compact ? 110.78 : 124.93;
  const height = 48.56;
  const units = (count, length, x, y, angle, scale) => Array.from({ length: count }, (_, i) =>
    `<g transform="translate(${x} ${y}) rotate(${angle}) translate(${(i * length / count).toFixed(3)} -5.7) scale(${scale} 1)">` +
    '<path fill-rule="evenodd" d="M.41 .075 3.64 -1.24 6.84 -.034 3.64 1.26Z M.91 .075 3.64 -1.14 6.34 -.034 3.64 1.15Z"/><circle cx="8.28" r=".9"/></g>').join('');
  const corner = (x, y, angle) => `<g transform="translate(${x} ${y}) rotate(${angle})">` +
    '<path fill-rule="evenodd" d="M-5.74 -3.33Q-4.63 -4.15 -2.92 -4.92Q-3.58 -3.58 -3.94 -2.02Q-5 -1.27 -5.94 -.2Z M-5.8 -.59Q-5.07 -1.39 -4.08 -2.14Q-3.73 -3.53 -3.23 -4.64Q-4.55 -4.04 -5.63 -3.23Z"/><circle cx="-1.52" cy="-5.33" r=".92"/></g>';
  return `<svg class="jjf-title-frame" aria-hidden="true" preserveAspectRatio="none" viewBox="-7 -7 ${width + 14} ${height + 14}" xmlns="http://www.w3.org/2000/svg">` +
    units(columns, width, 0, 0, 0, width / columns / 9.61) + units(rows, height, width, 0, 90, 1.01) +
    units(columns, width, width, height, 180, width / columns / 9.61) + units(rows, height, 0, height, 270, 1.01) +
    corner(0, 0, 0) + corner(width, 0, 90) + corner(width, height, 180) + corner(0, height, 270) + '</svg>';
}
