/** Whether the server's web manifest names another Android app than this one. (Until there is one, it names none.) */
export function hasNewApp(manifest: unknown, own: string | undefined): boolean {
  const { related_applications: apps = [] } = manifest as {
    related_applications?: { platform: string; id: string }[];
  };
  const app = apps.find((a) => a.platform === 'play');
  return !!app && !!own && app.id !== own;
}
