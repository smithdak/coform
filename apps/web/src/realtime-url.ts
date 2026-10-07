/** HTTPS installations terminate TLS and proxy collaboration at the application origin. */
export function collaborationUrl(location: Pick<Location, 'protocol' | 'host' | 'hostname'>, development: boolean, configured?: string): string {
  if (configured) return configured;
  const secure = location.protocol === 'https:';
  const authority = secure || development ? location.host : `${location.hostname}:3002`;
  return `${secure ? 'wss' : 'ws'}://${authority}/collaboration`;
}
