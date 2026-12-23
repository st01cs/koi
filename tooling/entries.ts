import { fixture, baseUrl } from './fixture.ts'
import { execFileSync } from 'node:child_process'
const { owner, workspace, project, agent } = await fixture('AC-28')
const { token } = await agent('Delivery')
for (const [app, ...args] of [['cli', '--rest'], ['cli'], ['mcp'], ['mcp', '--mixed']]) {
  const result = execFileSync(process.execPath, ['--import', 'tsx', `apps/${app}/smoke.ts`, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      API_URL: baseUrl,
      API_TOKEN: token,
      WORKSPACE_ID: workspace.id,
      PROJECT_ID: project.id,
      REVIEWER_ID: owner.actor.id,
    },
  })
  console.log(result.trim())
}
