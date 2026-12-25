/** Minutes since midnight in the harbour zone. */
export function toHarbourMinutes(date: Date, offset: number): number {
  return (date.getUTCHours() * 60 + date.getUTCMinutes() + offset + 1440) % 1440;
}
