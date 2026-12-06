// The app and content origins, and the cross-site isolation contract between them. Open Artifacts serves each
// artifact on its own host of the content origin so a page can never read the app's session cookie; that only holds
// when the two origins are different registrable sites (docs/architecture.md, "Security model").
import { getDomain, parse } from 'tldts';

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** The registrable domain ("site") of a host name, by the Public Suffix List with its private section, as browsers use it. */
export function siteOf(hostname: string): string | null {
  return getDomain(hostname, { allowPrivateDomains: true });
}

/** Problems with a domain name under a public suffix, as messages prefixed with `where` (empty: none). */
function checkDomainName(name: string, where: string, example: string): string[] {
  if (name !== name.toLowerCase()) return [`${where}: must be lower case (${name})`];
  if (!HOSTNAME.test(name)) return [`${where}: "${name}" is not a domain name such as ${example}`];
  const info = parse(name, { allowPrivateDomains: true });
  if (info.isIp) return [`${where}: must be a domain name, not an IP address`];
  if (!info.isIcann && !info.isPrivate) return [`${where}: "${name}" is not under a known public suffix`];
  if (info.domain === null) return [`${where}: "${name}" is a public suffix; use a domain registered under it`];
  return [];
}

/** Problems with a content zone name, as messages (empty: none). */
export function checkContentZone(zone: string): string[] {
  return checkDomainName(zone, 'domains.content', 'example-content.net');
}

/**
 * Problems with the app's host name (`domains.app`), as messages (empty: none). It may be a zone's apex or any name
 * under a zone of the account, but never on the content zone's site: the kit does not set OA_CONTENT_SAME_SITE.
 */
export function checkAppHostname(hostname: string, contentZone: string): string[] {
  const where = 'domains.app';
  const problems = checkDomainName(hostname, where, 'artifacts.example.com');
  if (problems.length > 0) return problems;
  if (siteOf(hostname) === 'workers.dev' || hostname.endsWith('.workers.dev')) return [`${where}: leave it out to use the workers.dev address; it takes a host name of your own zone`];
  const contentSite = siteOf(`art-0000000000.${contentZone}`);
  if (contentSite !== null && siteOf(hostname) === contentSite) {
    return [
      `${where}: ${hostname} is on the same site (${contentSite}) as the content zone ${contentZone}. Artifact pages would be ` +
        'neighbours of the app (they could reach its session cookie); use a host name of another registrable domain.',
    ];
  }
  return [];
}

export interface Origins {
  /** https://<hostname> (domains.app) or https://<worker>.<subdomain>.workers.dev */
  app: string;
  /** https://{id}.<zone>, the form OA_CONTENT_ORIGIN takes. */
  content: string;
}

/** The Worker's workers.dev host name. */
export function workersDevHost(workerName: string, accountSubdomain: string): string {
  return `${workerName}.${accountSubdomain}.workers.dev`;
}

/**
 * The two origins: the app on its own host name (`appHostname`) or else on workers.dev, and a wildcard content zone.
 * Throws when they would share a site: the kit never sets OA_CONTENT_SAME_SITE, so such a deployment would weaken page
 * isolation (and the Worker would refuse to start).
 */
export function deriveOrigins(input: { workerName: string; accountSubdomain: string | null; contentZone: string; appHostname?: string | undefined }): Origins {
  const zoneProblems = checkContentZone(input.contentZone);
  if (zoneProblems.length > 0) throw new Error(zoneProblems.join('; '));
  let appHost: string;
  if (input.appHostname !== undefined) {
    const appProblems = checkAppHostname(input.appHostname, input.contentZone);
    if (appProblems.length > 0) throw new Error(appProblems.join('; '));
    appHost = input.appHostname;
  } else {
    if (!input.accountSubdomain) throw new Error('The account has no workers.dev subdomain, and domains.app is not set.');
    appHost = workersDevHost(input.workerName, input.accountSubdomain);
    if (!HOSTNAME.test(appHost)) throw new Error(`The app host name "${appHost}" is not valid.`);
  }
  const sampleContentHost = `art-0000000000.${input.contentZone}`;
  const appSite = siteOf(appHost);
  const contentSite = siteOf(sampleContentHost);
  if (!appSite || !contentSite) throw new Error(`Cannot determine the registrable site of ${appHost} or ${sampleContentHost}.`);
  if (appSite === contentSite) {
    throw new Error(`The app (${appHost}) and the content origin (*.${input.contentZone}) are the same site (${appSite}). They must be different registrable domains.`);
  }
  if (appHost === input.contentZone || appHost.endsWith(`.${input.contentZone}`)) {
    throw new Error(`The app host ${appHost} is under the content zone ${input.contentZone}: the route would capture the app.`);
  }
  return { app: `https://${appHost}`, content: `https://{id}.${input.contentZone}` };
}

/** The zone names that could hold a host name, most specific first: the name itself, then each parent down to its site. */
export function zoneCandidates(hostname: string): string[] {
  const site = siteOf(hostname);
  if (!site) return [];
  const labels = hostname.split('.');
  const out: string[] = [];
  for (let i = 0; i < labels.length; i++) {
    const candidate = labels.slice(i).join('.');
    out.push(candidate);
    if (candidate === site) break;
  }
  return out;
}
