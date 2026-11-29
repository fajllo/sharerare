// What the route line says at each hop: this device, the network (or the edge
// of each network and the internet between them), the other device. Pure, so
// it can be unit tested.
//
// Nothing here is guessed. A hop gets its name and its line of data only from
// what was reported: by the link (mesh.js, linkFacts: addresses, protocol,
// encryption, round trip), by the pairing service (this device's network label
// and provider) or by the other device (its label and provider, which are
// labels and not facts). Where nobody said anything, the hop keeps plain words
// and an empty line.

export const fmtRtt = (ms) => (ms == null ? '' : ms < 1 ? '<1 ms' : `${Math.round(ms)} ms`);

// An IPv6 address is too long for a label: its first two groups and its last.
export function shortAddress(address) {
  const a = String(address || '');
  if (!a.includes(':') || a.length <= 20) return a;
  const groups = a.split(':').filter(Boolean);
  return `${groups.slice(0, 2).join(':')}:…:${groups.at(-1)}`;
}

const SAYS = {
  lan: (who) => `Files travel straight between this device and ${who} over the local network, encrypted. They don’t leave it, and no server carries them.`,
  internet: (who) => `Files travel straight between this device and ${who} across the internet, encrypted. Routers pass them on. No server stores or relays them.`,
  direct: (who) => `Files travel straight between this device and ${who}, encrypted. No server carries them.`,
};
const at = (end) => `${end.address}${end.port ? `, port ${end.port}` : ''}`;

// route: 'lan' | 'internet' | anything else (the browser won't say).
// me: { net: { id, family, via } | null, sent }   them: { name, kindLabel, net, via, sent }
// `sent` is bytes that end has sent to the other over this link; size() words a byte count.
export function routeHops({ route, facts, me = {}, them = {} }, size = (n) => `${n} B`) {
  const kind = route === 'lan' || route === 'internet' ? route : 'direct';
  const local = facts?.local ?? {};
  const remote = facts?.remote ?? {};
  const who = them.name || 'the other device';
  const net = me.net ?? {};
  const tech = [facts?.protocol, facts?.tls].filter(Boolean).join(' · ');
  // An end's own address is one the network didn't hand out to the world.
  const own = (end) => (end.address && !end.behindNat && !end.public ? end : null);
  const open = (end) => (end.address && end.public ? end : null);
  const mine = own(local);
  const theirs = own(remote);

  const hops = [{
    cls: 'me',
    name: 'You',
    data: mine ? shortAddress(mine.address) : me.sent > 0 ? `sent ${size(me.sent)}` : local.network ?? '',
    rest: [
      `This device${local.network ? `, on ${local.network}` : ''}.`,
      mine ? `Its end of the link is ${at(mine)}.` : kind === 'internet' ? 'Its own address stays inside your network.' : 'The browser keeps its local address to itself.',
      me.sent > 0 && `Sent to ${who}: ${size(me.sent)}.`,
    ],
  }];

  if (kind === 'internet') {
    const pub = open(local);
    hops.push({
      cls: 'edge',
      glyph: 'router',
      name: net.via || 'Your network',
      data: pub ? shortAddress(pub.address) : [net.id, net.family].filter(Boolean).join(' · '),
      rest: [
        `${net.via ? `${net.via}: the` : 'The'} network this device is on${net.id ? `, which the pairing service calls ${net.id}` : ''}.`,
        pub && `Your public address on this link is ${at(pub)}. ${who} can see it.`,
      ],
    });
  }

  const told = [
    facts?.rtt != null && `One round trip takes ${fmtRtt(facts.rtt)}.`,
    tech && `The link runs over ${facts.protocol || 'the network'}${facts.tls ? `, encrypted with ${facts.tls}${facts.cipher ? ` (${facts.cipher})` : ''}` : ''}.`,
  ];
  hops.push({
    cls: 'mid',
    glyph: kind === 'lan' ? 'router' : kind === 'internet' ? 'globe' : 'link',
    name: kind === 'lan' ? 'Local network' : kind === 'internet' ? 'Internet' : 'Direct link',
    data: (kind === 'lan' ? [net.id, tech] : [tech]).filter(Boolean).join(' · '),
    rest: [SAYS[kind](who), ...told],
  });

  if (kind === 'internet') {
    const pub = open(remote);
    hops.push({
      cls: 'edge',
      glyph: 'router',
      name: them.via || 'Their network',
      data: pub ? shortAddress(pub.address) : them.net || '',
      rest: [
        `${them.via ? `${them.via}: the` : 'The'} network ${who} is on${them.net ? `, which the pairing service calls ${them.net}` : ''}.`,
        them.via && `The name is what ${who} reports.`,
        pub && `Its public address on this link is ${at(pub)}.`,
      ],
    });
  }

  hops.push({
    cls: 'them',
    name: who,
    data: theirs ? shortAddress(theirs.address) : them.sent > 0 ? `sent ${size(them.sent)}` : '',
    rest: [
      `${who}${them.kindLabel ? `: ${them.kindLabel.toLowerCase()}` : ''}.`,
      theirs && `Its end of the link is ${at(theirs)}.`,
      them.sent > 0 && `Sent to you: ${size(them.sent)}.`,
    ],
  });

  return hops.map((hop) => ({ ...hop, data: hop.data || '', rest: hop.rest.filter(Boolean).join(' ') }));
}
