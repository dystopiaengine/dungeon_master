// Turns sim events into the announcer's log lines. Used by the CLI and the browser log.
import { LOOT_BY_ID, TRAP_BY_ID } from './content';
import type { SimEvent } from './sim';

export type Tone = 'info' | 'good' | 'bad' | 'drama' | 'system';

export function describeEvent(e: SimEvent, names: Record<string, string>): string | null {
  return narrate(e, names)?.text ?? null;
}

export function narrate(e: SimEvent, names: Record<string, string>): { text: string; tone: Tone } | null {
  const n = (id: string) => names[id] ?? id;
  switch (e.type) {
    case 'plan':
      return { text: `PARTY PLAN: ${e.reason}`, tone: 'system' };
    case 'attack':
      if (e.spell === 'firebolt') return { text: `${n(e.id)} hurls a firebolt at ${n(e.target)}${e.hit ? '' : ' and misses'}.`, tone: 'info' };
      if (e.spell === 'heavyBlow') return { text: e.hit ? `${n(e.id)} lands a HEAVY BLOW on ${n(e.target)}!` : `${n(e.id)} swings a huge blow at ${n(e.target)} and misses.`, tone: e.hit ? 'drama' : 'info' };
      if (e.spell === 'slam') return { text: `${n(e.id)} SLAMS the ground under ${n(e.target)}!`, tone: 'drama' };
      if (e.crit) return { text: `CRITICAL! ${n(e.id)} hits ${n(e.target)} hard.`, tone: 'drama' };
      return null;
    case 'death':
      return { text: `☠ ${n(e.id)} has died (${e.cause === e.killer ? n(e.cause) : names[e.cause] ?? e.cause}).`, tone: 'bad' };
    case 'trap':
      return { text: `${n(e.by)} triggers the ${TRAP_BY_ID[e.trapType]?.name ?? e.trapType}!`, tone: 'drama' };
    case 'trapSpotted':
      return { text: `${n(e.by)} spots a hidden trap.`, tone: 'info' };
    case 'trapDisarmed':
      return { text: `${n(e.by)} disarms a trap. The audience groans.`, tone: 'info' };
    case 'explosion':
      return { text: `💥 KABOOM! ${n(e.by)} ignites the gas cloud!`, tone: 'drama' };
    case 'alert':
      return { text: `${n(e.id)} hears the alarm and comes running.`, tone: 'info' };
    case 'reveal':
      if (e.by) return { text: `${n(e.by)} spots ${n(e.id)} lurking on the ceiling!`, tone: 'good' };
      return { text: `${n(e.id)} drops from the ceiling!`, tone: 'drama' };
    case 'loot': {
      const item = LOOT_BY_ID[e.item];
      return { text: `${n(e.id)} grabs ${item ? item.name : e.item}${item?.cursed ? ' (cursed!)' : ''}.`, tone: 'good' };
    }
    case 'leave':
      if (e.how === 'escaped') return { text: `🚪 ${n(e.id)} escapes through the exit!`, tone: 'good' };
      if (e.how === 'retreated') return { text: `${n(e.id)} retreats out the entrance.`, tone: 'info' };
      return { text: `${n(e.id)} is dragged out when the episode runs over time.`, tone: 'info' };
    case 'say':
      return { text: `${n(e.id)}: "${e.text}"`, tone: 'info' };
    case 'abandon':
      return { text: `BETRAYAL! ${n(e.id)} abandons ${e.allies.map(n).join(' and ')}${e.reason === 'loot' ? ' to chase loot' : ' and runs'}!`, tone: 'drama' };
    case 'phase':
      return { text: `${n(e.id)} enters phase ${e.phase}!`, tone: 'drama' };
    case 'heal':
      return { text: `${n(e.id)} heals ${n(e.target)} for ${e.amount}.`, tone: 'good' };
    case 'taunt':
      return { text: `${n(e.id)} bellows a taunt. Everyone looks at them.`, tone: 'info' };
    case 'gas':
      return { text: 'A cloud of very flammable gas fills the corridor.', tone: 'info' };
    case 'status':
      if (e.status === 'stunned') return e.on ? { text: `${n(e.id)} is stunned.`, tone: 'info' } : null;
      if (e.status === 'frightened') return e.on ? { text: `${n(e.id)} is FRIGHTENED and wants to be anywhere else.`, tone: 'drama' } : { text: `${n(e.id)} pulls themself together.`, tone: 'info' };
      return null;
    case 'trick':
      switch (e.trick) {
        case 'kite': return { text: `${n(e.id)} skips back out of reach.`, tone: 'info' };
        case 'heavyBlow': return null; // narrated by the attack
        case 'collapse': return { text: `${n(e.id)} collapses into a pile of bones... for now.`, tone: 'info' };
        case 'reassemble': return { text: `${n(e.id)} REASSEMBLES! The crowd loses it.`, tone: 'drama' };
        case 'swarm': return { text: `The goblins swarm together. ${n(e.id)} feels brave.`, tone: 'info' };
      }
      return null;
    case 'end':
      return { text: `EPISODE OVER: ${e.reason}.`, tone: 'system' };
    default:
      return null;
  }
}
