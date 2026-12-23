import { useId, useState } from 'react'
import type { Translate } from '@/i18n/use-translate'
import { getClaudeAccountLabel } from '@/lib/provider-accounts/claude-account-label'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

export function ClaudeWorkspaceAccountSetting({
  model,
  t
}: {
  model: AccountsPaneSectionModel
  t: Translate
}): React.JSX.Element {
  const saved = model.settings.claudeWorkspaceAccountRouting
  const [root, setRoot] = useState(saved?.root ?? '')
  const [workAccountId, setWorkAccountId] = useState(saved?.workAccountId ?? '')
  const [personalAccountId, setPersonalAccountId] = useState(saved?.personalAccountId ?? '')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const prefix = useId()
  const title = t('accounts.claude.projectAccount.title', 'Claude accounts by project')
  const description = t(
    'accounts.claude.projectAccount.description',
    'Child worktrees follow their project. Open new terminals after changing this setting.'
  )
  const accounts = model.claudeAccounts.accounts
    .filter(
      (account) =>
        account.managedAuthRuntime !== 'wsl' && !account.needsSignIn && !account.runsOnSystemDefault
    )
    .map((account) => ({
      id: account.id,
      label: getClaudeAccountLabel(model.claudeAccounts, account.id)
    }))
  if (
    model.claudeAccounts.systemDefaultEmail &&
    model.claudeAccounts.systemDefaultOrganizationUuid
  ) {
    accounts.unshift({
      id: 'system',
      label: getClaudeAccountLabel(model.claudeAccounts, null)
    })
  }
  const ready =
    root.trim() &&
    workAccountId !== personalAccountId &&
    accounts.some((account) => account.id === workAccountId) &&
    accounts.some((account) => account.id === personalAccountId)

  async function save(disable: boolean): Promise<void> {
    setPending(true)
    setError('')
    try {
      await model.updateSettingsOrThrow({
        claudeWorkspaceAccountRouting: disable
          ? null
          : { root: root.trim(), workAccountId, personalAccountId }
      })
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setPending(false)
    }
  }

  const fields = [
    {
      key: 'work',
      label: t('accounts.claude.projectAccount.inside', 'Account for projects in this folder'),
      value: workAccountId,
      select: setWorkAccountId
    },
    {
      key: 'personal',
      label: t('accounts.claude.projectAccount.outside', 'Account for other projects'),
      value: personalAccountId,
      select: setPersonalAccountId
    }
  ]
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={['claude', 'account', 'work', 'personal', 'project', 'worktree']}
      className="space-y-3 py-3"
    >
      <div>
        <p className="text-sm font-medium">{title}</p>
        <p className="text-settings-detail text-muted-foreground">{description}</p>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${prefix}-root`}>
          {t('accounts.claude.projectAccount.root', 'Project root folder')}
        </Label>
        <div className="flex items-center gap-2">
          <Input
            id={`${prefix}-root`}
            className="min-w-0 flex-1 font-mono"
            value={root}
            onChange={(event) => setRoot(event.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setError('')
              void window.api.shell.pickDirectory({ defaultPath: root || undefined }).then(
                (path) => {
                  if (path) {
                    setRoot(path)
                  }
                },
                () =>
                  setError(
                    t(
                      'accounts.claude.projectAccount.pickError',
                      'The folder picker could not be opened.'
                    )
                  )
              )
            }}
          >
            {t('accounts.claude.projectAccount.browse', 'Browse…')}
          </Button>
        </div>
      </div>
      {fields.map((field) => (
        <div className="flex items-center justify-between gap-3" key={field.key}>
          <Label htmlFor={`${prefix}-${field.key}`}>{field.label}</Label>
          <Select value={field.value} onValueChange={field.select}>
            <SelectTrigger id={`${prefix}-${field.key}`} className="w-56">
              <SelectValue
                placeholder={t('accounts.claude.projectAccount.choose', 'Choose an account')}
              />
            </SelectTrigger>
            <SelectContent>
              {accounts.map((account) => (
                <SelectItem key={account.id} value={account.id}>
                  {account.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ))}
      {accounts.length < 2 && (
        <p className="text-settings-detail text-muted-foreground">
          {t(
            'accounts.claude.projectAccount.addTwo',
            'Choose two different Claude subscriptions on this computer. One can be System Default.'
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="text-settings-detail text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        {saved && (
          <Button variant="outline" size="sm" disabled={pending} onClick={() => void save(true)}>
            {t('accounts.claude.projectAccount.disable', 'Disable project routing')}
          </Button>
        )}
        <Button size="sm" disabled={pending || !ready} onClick={() => void save(false)}>
          {t('accounts.claude.projectAccount.save', 'Save project accounts')}
        </Button>
      </div>
    </SearchableSetting>
  )
}
