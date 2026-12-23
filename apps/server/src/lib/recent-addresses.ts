/**
 * Addresses a signed-in device has used lately, whoever's. A stranger can use up an account's failed sign-ins,
 * but not those of a home where Carrel is already in use, so a new device can be signed in there.
 */
const FOR_MS = 7 * 24 * 60 * 60 * 1000;
const MOST = 1000;

export class RecentAddresses {
  private seen = new Map<string, number>();

  saw(address: string, now = Date.now()) {
    if (address === 'unknown') return;
    this.seen.delete(address);
    this.seen.set(address, now);
    if (this.seen.size > MOST) this.seen.delete(this.seen.keys().next().value!);
  }

  has(address: string, now = Date.now()): boolean {
    return now - (this.seen.get(address) ?? -Infinity) < FOR_MS;
  }
}
