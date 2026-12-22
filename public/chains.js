'use strict';
// Chain finder: which STIHL or ECHO chain fits a saw and bar size.
// From dealer and retailer listings (Dec 2026). old = earlier part numbers a chain replaces. Confirm against STIHL's and ECHO's
// dealer parts lookup; add or fix rows here. saws = models the chain is listed for.
const CHAINS = [
  // STIHL 3/8" low profile, .050 (Picco Micro 3)
  { brand: 'STIHL', chain: '63PM3', pitch: '3/8" low profile', gauge: '.050', bar: 12, dl: 45, pn: '', saws: [] },
  { brand: 'STIHL', chain: '63PM3', pitch: '3/8" low profile', gauge: '.050', bar: 14, dl: 50, pn: '3636 005 0050', saws: [] },
  { brand: 'STIHL', chain: '63PM3', pitch: '3/8" low profile', gauge: '.050', bar: 16, dl: 55, pn: '', saws: ['MS170', 'MS180'], note: 'One listing says 57 links: count the old chain.' },
  { brand: 'STIHL', chain: '63PM3', pitch: '3/8" low profile', gauge: '.050', bar: 18, dl: 61, pn: '3636 005 0061', saws: [], note: '61 or 62 links depending on the bar: count the old chain.' },
  // STIHL .325, .063
  { brand: 'STIHL', chain: '26RS / 26RM3', pitch: '.325', gauge: '.063', bar: 16, dl: 67, pn: '', saws: ['MS271', 'MS291'], note: 'Only non-STIHL listings found: check the bar.' },
  { brand: 'STIHL', chain: '26RM3', pitch: '.325', gauge: '.063', bar: 18, dl: 74, pn: '3689 005 0074', saws: ['MS261', 'MS271', 'MS291'] },
  { brand: 'STIHL', chain: '26RS', pitch: '.325', gauge: '.063', bar: 20, dl: 81, pn: '3639 005 0081', saws: ['MS271', 'MS291'] },
  // STIHL 3/8", .050
  { brand: 'STIHL', chain: '33RS3', pitch: '3/8"', gauge: '.050', bar: 20, dl: 72, pn: '3624 005 0072', saws: ['MS311', 'MS362', 'MS391', 'MS400', 'MS462', 'MS500I', 'MS661'] },
  // ECHO 3/8" low profile, .050 (low kickback)
  { brand: 'ECHO', chain: '91PX', pitch: '3/8" low profile', gauge: '.050', bar: 14, dl: 52, pn: '91PX52CQ', saws: ['CS303T', 'CS310', 'CS352', 'CS370'] },
  { brand: 'ECHO', chain: '91PX', pitch: '3/8" low profile', gauge: '.050', bar: 16, dl: 57, pn: '91PX57CQ', saws: ['CS310', 'CS352', 'CS355T', 'CS361P', 'CS370', 'CS400'] },
  { brand: 'ECHO', chain: '91PX', pitch: '3/8" low profile', gauge: '.050', bar: 18, dl: 62, pn: '91PX62CQ', saws: ['CS370', 'CS400', 'CS4010'] },
  // ECHO .325, .050
  { brand: 'ECHO', chain: '20BPX', pitch: '.325', gauge: '.050', bar: 16, dl: 66, pn: '20BPX66CQ', saws: ['CS490', 'CS4510'] },
  { brand: 'ECHO', chain: '20BPX', pitch: '.325', gauge: '.050', bar: 18, dl: 72, pn: '20BPX72CQ', saws: ['CS490', 'CS4510'] },
  { brand: 'ECHO', chain: '20BPX', pitch: '.325', gauge: '.050', bar: 20, dl: 78, pn: '20BPX78CQ', saws: ['CS490', 'CS4510'] },
  { brand: 'ECHO', chain: '20LPX', pitch: '.325', gauge: '.050', bar: 16, dl: 66, pn: '20LPX66CQ', saws: ['CS501P'] },
  { brand: 'ECHO', chain: '20LPX', pitch: '.325', gauge: '.050', bar: 18, dl: 72, pn: '20LPX72CQ', saws: ['CS501P'] },
  { brand: 'ECHO', chain: '20LPX', pitch: '.325', gauge: '.050', bar: 20, dl: 78, pn: '20LPX78CQ', saws: ['CS501P'] },
  // ECHO 3/8", .050 (pro)
  { brand: 'ECHO', chain: '72LPX', pitch: '3/8"', gauge: '.050', bar: 20, dl: 70, pn: '72LPX70CQ', saws: ['CS580', 'CS590', 'CS620P'] },
  { brand: 'ECHO', chain: '72LPX', pitch: '3/8"', gauge: '.050', bar: 20, dl: 72, pn: '72LPX72CQ', saws: ['CS7310P'] },
  { brand: 'ECHO', chain: '72LPX', pitch: '3/8"', gauge: '.050', bar: 24, dl: 84, pn: '72LPX84CQ', saws: ['CS590', 'CS7310P'] },
  { brand: 'ECHO', chain: '72LPX', pitch: '3/8"', gauge: '.050', bar: 32, dl: 105, pn: '72LPX105CQ', saws: [] }
];

// "STIHL MS 271 Farm Boss", bar "18", pitch ".325", gauge ".063" -> matching chains, best first
function chainFind(text, bar, pitch, gauge) {
  const t = String(text || '').toUpperCase();
  const m = t.match(/\b(MSA|MS|CS|DCS)\s*-?\s*(\d{3,4})\s*([A-Z]{0,2})\b/);
  const model = m ? m[1] + m[2] + m[3] : '';
  const brand = /STIHL|\bMSA?\s*-?\d/.test(t) ? 'STIHL' : /ECHO|\bCS\s*-?\s*\d/.test(t) ? 'ECHO' : '';
  const b = Number(String(bar || '').replace(/[^\d.]/g, '')) || Number((t.match(/\b(1[0-9]|2[0-9]|3[0-6])\s*(?:"|IN\b|INCH)/) || [])[1]) || null;
  const fits = r => model && r.saws.some(s => model === s || model.startsWith(s));
  const pitchOk = r => !pitch || (pitch === '3/8LP' ? r.pitch.includes('low') : pitch === '3/8' ? r.pitch === '3/8"' : r.pitch === pitch);
  if (!brand && !b) return { model, brand, bar: b, rows: [] };
  let rows = CHAINS.filter(r => (!brand || r.brand === brand) && (!b || r.bar === b) && pitchOk(r) && (!gauge || r.gauge === gauge));
  const exact = rows.some(fits);
  if (exact) rows = rows.filter(fits);
  return { model, brand, bar: b, exact, rows: rows.slice(0, 8) };
}
const chainLabel = r => `${r.brand} ${r.chain} chain, ${r.bar} in, ${r.dl} drive links (${r.pitch}, ${r.gauge})`;
const chainPart = r => r.pn || `${r.chain.split(' ')[0]}-${r.dl}`;
// A part number typed in (new or old) -> that chain, and whether it was an old number
function chainByPart(q) {
  const n = String(q || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (n.length < 6) return null;
  for (const r of CHAINS) {
    if (r.pn && r.pn.toUpperCase().replace(/[^A-Z0-9]/g, '') === n) return { r, old: '' };
    const o = (r.old || []).find(x => x.toUpperCase().replace(/[^A-Z0-9]/g, '') === n);
    if (o) return { r, old: o };
  }
  return null;
}
