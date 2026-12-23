import { workflow } from './workflow.ts'
await workflow(process.argv.includes('--rest') ? 'rest' : 'cli')
