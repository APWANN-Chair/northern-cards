// One row per paid seat, so each person has their own Reg # and check-in box.
// The first seat keeps the order line's id (earlier check-ins stay attached); the others are id+1, id+2, ...
export function splitNames(s) {
  return String(s || '').split(/\s*(?:,|;|\n|&|\band\b|\+)\s*/i)
    .map(x => x.trim())
    .filter(x => /[a-z]/i.test(x) && !/^(n\/?a|none|no|na|tbd)$/i.test(x));
}

export function splitSeats(reg) {
  const names = splitNames(reg.extra);
  const seats = Math.max(1, Math.floor(reg.qty) || 1);
  const payer = reg.buyer || (reg.name === '(no name)' ? '' : reg.name);
  const over = names.slice(seats - 1);   // names listed beyond the seats paid for
  const notes = [seats > 1 ? 'Paid for ' + seats + ' seats' : '', over.length ? 'Also listed, no paid seat: ' + over.join(', ') : '', reg.other];
  const out = [{ ...reg, extra: '', qty: 1, other: notes.filter(Boolean).join('; ') }];
  for (let k = 1; k < seats; k++) out.push({
    ...reg,
    id: reg.id + '+' + k,
    name: names[k - 1] || 'Guest ' + k + ' of ' + (payer || 'unnamed buyer'),
    extra: '', qty: 1, buyer: payer, guest: true,
    dietary: '',
    other: reg.dietary ? 'Dietary note on this order: ' + reg.dietary : '',
  });
  return out;
}
