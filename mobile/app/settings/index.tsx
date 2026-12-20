import { Redirect, useLocalSearchParams } from 'expo-router'
import { RowIcon } from '@screens/row-icon'
import { SettingsList } from '@screens/settings/list'
import { Page, Row } from '@ui'
import { Smartphone } from '@ui/icons'
import { useNewerVersion } from '../../src/version'

/** igor's settings, and this phone's */
export default function Settings() {
  // links in old messages: /settings#brains
  const { '#': section } = useLocalSearchParams<{ '#'?: string }>()
  if (section) return <Redirect href={{ pathname: '/settings/[section]', params: { section } }} />
  return (
    <Page title="Settings">
      <SettingsList>
        <Row href="/settings/phone" icon={<RowIcon of={Smartphone} />} title="This phone">
          {useNewerVersion() && 'Update'}
        </Row>
      </SettingsList>
    </Page>
  )
}
