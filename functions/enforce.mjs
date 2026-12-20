// Safety net: once an hour, close any free-plan class that is past its time limit.
import { parseMeta, twirp } from '../lib/lk.mjs';

export default async () => {
  try {
    const { rooms } = await twirp('ListRooms', {});
    let closed = 0;
    for (const r of rooms || []) {
      const m = parseMeta(r.metadata);
      if (m.endsAt && Date.now() >= m.endsAt + 60000) { await twirp('DeleteRoom', { room: r.name }); closed++; }
    }
    console.log('Expired classes closed:', closed);
  } catch (e) { console.error('enforce failed', e); }
};
export const config = { schedule: '@hourly' };
