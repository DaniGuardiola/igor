import { useLocalSearchParams } from 'expo-router'
import { signInAgain } from '../src/connect'
import { IgorPage } from '../src/igor-page'

/** igor:///web?path=/settings */
export default function Web() {
  const { path = '' } = useLocalSearchParams<{ path?: string }>()
  return <IgorPage path={path} onSignIn={signInAgain} />
}
