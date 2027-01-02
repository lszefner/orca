// Bot settings: which Claude account the bot's new chats use while accounts are separated by project.
import { KeyRound } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { SettingsInsetRow } from './BotSettingsRows'

export function BotClaudeAccountRow({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const title = t('bots.settingsView.claudeAccount.title', 'Claude account')
  return (
    <SettingsInsetRow
      icon={<KeyRound />}
      title={title}
      detail={t(
        'bots.settingsView.claudeAccount.detail',
        'For new chats while Claude accounts are separated by project. Existing chats keep their account.'
      )}
      wrapDetail
      wrapEnd="select"
      end={
        <Select
          value={bot.claudeAccount ?? 'folder'}
          onValueChange={(next) => void update({ claudeAccount: next === 'work' ? 'work' : null })}
        >
          <SelectTrigger size="xs" aria-label={title}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="folder">
              {t('bots.settingsView.claudeAccount.folder', 'Follow project folders')}
            </SelectItem>
            <SelectItem value="work">
              {t('bots.settingsView.claudeAccount.work', 'Always use work')}
            </SelectItem>
          </SelectContent>
        </Select>
      }
    />
  )
}
