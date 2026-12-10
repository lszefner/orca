import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { ClaudeProjectAccounts } from '../../../claude-accounts/profiles/routing/claude-project-accounts'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { applyClaudeEnvPatch } from '../../../claude-accounts/runtime-auth/environment'
import { claudeConfigDirEnvPatch, withoutInheritedClaudeConfigDir } from './claude-config-dir-pin'
import { resolveStructuredClaudeAccountHomePath } from '../../../runtime/agent-session/environment/structured-agent-account-home'

/** The account a launch runs under is the current selection; the receipt records what it used. */
export async function prepareClaudeLaunchAccount(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string
): Promise<ClaudeAccountRecipe> {
  if (!router) {
    return { route: 'system', home: recordHome, configDir: env.CLAUDE_CONFIG_DIR ?? null }
  }
  const preparation = await router.prepareLaunch()
  const home =
    preparation.provenance === 'system'
      ? await resolveStructuredClaudeAccountHomePath({
          launchEnv: env,
          wslDistro: null,
          getClaudeConfigDirectory: () => router.systemDefaultHome()
        })
      : preparation.configDir
  applyClaudeEnvPatch(env, preparation.envPatch)
  return preparation.provenance.startsWith('profile:')
    ? { route: 'managed', accountId: preparation.provenance.slice('profile:'.length), home }
    : { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null }
}

/** Pins the account a launch would run under now, without preparing its folder: managed settings
 *  can refuse flags per account, so flag checks must ask as that account. */
export async function withClaudeLaunchAccountPin(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  project?: ClaudeAccountRecipe
): Promise<Record<string, string>> {
  if (project) {
    return pinProjectClaudeEnv(env, project)
  }
  const home = router
    ? await resolveStructuredClaudeAccountHomePath({
        launchEnv: env,
        wslDistro: null,
        purpose: 'identity',
        getClaudeConfigDirectory: () => router.systemDefaultHome()
      })
    : recordHome
  return { ...env, ...claudeConfigDirEnvPatch(home, { env }) }
}

export function pinProjectClaudeEnv(
  env: NodeJS.ProcessEnv,
  recipe: ClaudeAccountRecipe
): Record<string, string> {
  const clean = withoutInheritedClaudeConfigDir(env)
  return recipe.route === 'managed' ? { ...clean, CLAUDE_CONFIG_DIR: recipe.home } : clean
}

export async function prepareProjectClaudeLaunch(
  projects: ClaudeProjectAccounts | undefined,
  recipe: ClaudeAccountRecipe,
  env: Record<string, string>
): Promise<ClaudeAccountRecipe> {
  await projects?.prepare(recipe)
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'CLAUDE_CONFIG_DIR') {
      delete env[key]
    }
  }
  Object.assign(env, pinProjectClaudeEnv(env, recipe))
  return recipe
}
