import { Redirect } from 'expo-router';

import { useSession } from '@/session/SessionProvider';

export default function Index() {
  const { status } = useSession();
  if (status === 'loading') return null;
  return <Redirect href={status === 'signedIn' ? '/library' : '/connect'} />;
}
