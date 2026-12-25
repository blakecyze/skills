type Listener = () => void;
const listeners = new Set<Listener>();
let harbour = "halifax";
export const getHarbour = () => harbour;
export const setHarbour = (next: string) => { harbour = next; listeners.forEach(l => l()); };
export const subscribe = (l: Listener) => { listeners.add(l); return () => listeners.delete(l); };
