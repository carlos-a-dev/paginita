// Extra Content-Security-Policy sources for the admin panel, from a comma-separated
// env value such as "cms.example.com, https://cdn.example.com". Each entry must be a
// single CSP host source: no spaces, quotes or semicolons that could add directives.
const HOST_SOURCE = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::(?:\d{1,5}|\*))?(?:\/[a-z0-9._~%\/-]*)?$/i;

export function parseCspHosts(value?: string | null): string[] {
  const hosts = String(value ?? '')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);
  for (const host of hosts) {
    if (!HOST_SOURCE.test(host)) {
      throw new Error(`CSP_EXTRA_HOSTS has an invalid host source: ${JSON.stringify(host)}`);
    }
  }
  return Array.from(new Set(hosts));
}
