// The app and content origins, and the cross-site isolation contract between them. Open Artifacts serves each
// artifact on its own host of the content origin so a page can never read the app's session cookie; that only holds
// when the two origins are different registrable sites (docs/architecture.md, "Security model").
import { getDomain, parse } from 'tldts';

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** The registrable domain ("site") of a host name, by the Public Suffix List with its private section, as browsers use it. */
export function siteOf(hostname: string): string | null {
  return getDomain(hostname, { allowPrivateDomains: true });
}

/** Problems with a content zone name, as messages (empty: none). */
export function checkContentZone(zone: string): string[] {
  const where = 'domains.content.zone';
  if (zone !== zone.toLowerCase()) return [`${where}: must be lower case (${zone})`];
  if (!HOSTNAME.test(zone)) return [`${where}: "${zone}" is not a domain name such as example-content.net`];
  const info = parse(zone, { allowPrivateDomains: true });
  if (info.isIp) return [`${where}: must be a domain name, not an IP address`];
  if (!info.isIcann && !info.isPrivate) return [`${where}: "${zone}" is not under a known public suffix`];
  if (info.domain === null) return [`${where}: "${zone}" is a public suffix; use a domain registered under it`];
  return [];
}

export interface Origins {
  /** https://<worker>.<subdomain>.workers.dev */
  app: string;
  /** https://{id}.<zone>, the form OA_CONTENT_ORIGIN takes. */
  content: string;
}

/**
 * The two origins of a workers.dev app with a wildcard content zone. Throws when they would share a site: the kit never
 * sets OA_CONTENT_SAME_SITE, so such a deployment would weaken page isolation (and the Worker would refuse to start).
 */
export function deriveOrigins(input: { workerName: string; accountSubdomain: string; contentZone: string }): Origins {
  const appHost = `${input.workerName}.${input.accountSubdomain}.workers.dev`;
  if (!HOSTNAME.test(appHost)) throw new Error(`The app host name "${appHost}" is not valid.`);
  const zoneProblems = checkContentZone(input.contentZone);
  if (zoneProblems.length > 0) throw new Error(zoneProblems.join('; '));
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
