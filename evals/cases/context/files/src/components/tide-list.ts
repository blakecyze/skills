import { tides } from '../generated/tides';
import { getHarbour } from '../state';
export const tideList = () => tides[getHarbour() as keyof typeof tides];
