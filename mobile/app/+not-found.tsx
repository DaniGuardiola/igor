import { useLocalSearchParams } from 'expo-router'
import { signInAgain } from '../src/connect'
import { IgorPage } from '../src/igor-page'

/** The app doesn't have it (yet): igor does. */
export default function NotFound() {
  const { 'not-found': parts = [], ...search } = useLocalSearchParams<Record<string, string> & { 'not-found': string[] }>()
  return <IgorPage path={`/${parts.map(encodeURIComponent).join('/')}?${new URLSearchParams(search)}`} onSignIn={signInAgain} />
}
