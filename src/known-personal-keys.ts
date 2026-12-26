/** Hashes of personal API keys this process has seen valid, so that a key in
 * use still gets its database lookup while the failed-lookup budgets are spent.
 * Being listed here grants nothing else: every request still reads the row, so
 * a revoked or expired key is refused at once, and then forgotten. */
export class KnownPersonalKeys {
    private readonly hashes = new Set<string>();

    constructor(private readonly max = 10_000) {}

    has(hash: string): boolean {
        return this.hashes.has(hash);
    }

    /** Past `max`, the key seen longest ago goes first. */
    remember(hash: string): void {
        this.hashes.delete(hash);
        for (const oldest of this.hashes) {
            if (this.hashes.size < this.max) break;
            this.hashes.delete(oldest);
        }
        this.hashes.add(hash);
    }

    forget(hash: string): void {
        this.hashes.delete(hash);
    }
}

export const knownPersonalKeys = new KnownPersonalKeys();
