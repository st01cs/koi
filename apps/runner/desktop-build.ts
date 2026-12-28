declare const __RUNNER_VERSION__: string
export const desktopBuild = typeof __RUNNER_VERSION__ === 'string' ? __RUNNER_VERSION__ : undefined
