import { Resolver } from 'node:dns/promises';

const domainTypos: ReadonlyMap<string, string> = new Map([
  ['gmial.com', 'gmail.com'], ['gamil.com', 'gmail.com'], ['gnail.com', 'gmail.com'],
  ['gmail.con', 'gmail.com'], ['gmail.co', 'gmail.com'], ['gmail.cmo', 'gmail.com'],
  ['yaho.com', 'yahoo.com'], ['yahoo.con', 'yahoo.com'], ['yhaoo.com', 'yahoo.com'],
  ['hotmial.com', 'hotmail.com'], ['hotmal.com', 'hotmail.com'], ['hotmail.con', 'hotmail.com'],
  ['outlok.com', 'outlook.com'], ['outllook.com', 'outlook.com'], ['outlook.con', 'outlook.com'],
  ['iclod.com', 'icloud.com'], ['icloud.con', 'icloud.com'],
]);

export function emailFormatIssue(value: unknown): string | undefined {
  if (typeof value !== 'string') return 'Missing email address';
  const email = value.trim();
  const [local, domain, extra] = email.split('@');
  if (
    email.length > 254 || !local || local.length > 64 || !domain || extra !== undefined ||
    !/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i.test(local) ||
    !domain.includes('.') || !/^[a-z]{2,63}$/i.test(domain.split('.').at(-1) ?? '') ||
    domain.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  ) {
    return 'Invalid email format';
  }
  const correction = domainTypos.get(domain.toLowerCase());
  if (correction) return `Likely domain typo. Check whether you meant ${correction}`;
}

export class MailDomainValidator {
  private readonly resolver = new Resolver({ timeout: 2000, tries: 2 });
  private readonly cache = new Map<string, string | null>();

  async check(domains: Iterable<string>): Promise<void> {
    const pending = [...new Set(domains)].filter(domain => !this.cache.has(domain)).values();
    await Promise.all(Array.from({ length: 20 }, async () => {
      for (const domain of pending) this.cache.set(domain, await this.lookup(domain));
    }));
  }

  issue(domain: string): string | undefined {
    return this.cache.get(domain) ?? undefined;
  }

  private async lookup(domain: string): Promise<string | null> {
    try {
      const mx = await this.resolver.resolveMx(domain);
      if (mx.some(record => record.exchange && record.exchange !== '.')) return null;
      if (mx.length) return 'Domain does not accept mail (Null MX)';
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOTFOUND') return 'Email domain does not exist';
      if (code !== 'ENODATA') return 'Mail domain could not be verified';
    }

    const addresses = await Promise.allSettled([
      this.resolver.resolve4(domain),
      this.resolver.resolve6(domain),
    ]);
    if (addresses.some(result => result.status === 'fulfilled' && result.value.length)) return null;
    return addresses.every(result => result.status === 'fulfilled' ||
      ['ENOTFOUND', 'ENODATA'].includes(result.reason?.code))
      ? 'Domain has no mail server or address records'
      : 'Mail domain could not be verified';
  }
}
