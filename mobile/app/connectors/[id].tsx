import { Redirect, useLocalSearchParams } from 'expo-router'

// links in old messages
export default function Connector() {
  return <Redirect href={{ pathname: '/plugins/[id]', params: { id: useLocalSearchParams<{ id: string }>().id } }} />
}
