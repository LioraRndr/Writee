interface MermaidApi {
  initialize(config: Record<string, unknown>): void
  render(id: string, source: string): Promise<{ svg: string }>
}

export interface MermaidColors {
  background: string
  primaryColor: string
  primaryTextColor: string
  primaryBorderColor: string
  secondaryColor: string
  tertiaryColor: string
  lineColor: string
  textColor: string
  fontFamily: string
  clusterBkg: string
  clusterBorder: string
  edgeLabelBackground: string
  darkMode?: boolean
}

let mermaidImport: Promise<MermaidApi> | null = null
let mermaidQueue: Promise<unknown> = Promise.resolve()
let mermaidId = 0
const MERMAID_CACHE_MAX = 80
const mermaidSvgCache = new Map<string, { id: string; svg: string }>()

function nextMermaidId(theme: string) {
  return `writee-mermaid-${theme}-${++mermaidId}`
}

function cloneCachedSvg(entry: { id: string; svg: string }, theme: string) {
  return entry.svg.replaceAll(entry.id, nextMermaidId(theme))
}

function loadMermaid() {
  mermaidImport ??= import('mermaid').then((module) => module.default as unknown as MermaidApi)
  return mermaidImport
}

export function currentMermaidColors(_theme: string): MermaidColors {
  const styles = getComputedStyle(document.documentElement)
  const value = (name: string) => styles.getPropertyValue(name).trim()
  return {
    background: value('--bg'),
    primaryColor: value('--accent-soft'),
    primaryTextColor: value('--ink'),
    primaryBorderColor: value('--line-strong'),
    secondaryColor: value('--bg-sunken'),
    tertiaryColor: value('--bg-elev'),
    lineColor: value('--ink-3'),
    textColor: value('--ink'),
    fontFamily: value('--font-ui'),
    clusterBkg: value('--bg-elev'),
    clusterBorder: value('--line'),
    edgeLabelBackground: value('--bg-elev'),
    darkMode: styles.colorScheme === 'dark',
  }
}

export function renderMermaid(source: string, theme: string, colors = currentMermaidColors(theme)) {
  const cacheKey = `${theme}\0${JSON.stringify(colors)}\0${source}`
  const cached = mermaidSvgCache.get(cacheKey)
  if (cached !== undefined) return Promise.resolve(cloneCachedSvg(cached, theme))
  const task = mermaidQueue.then(async () => {
    const again = mermaidSvgCache.get(cacheKey)
    if (again !== undefined) return cloneCachedSvg(again, theme)
    const mermaid = await loadMermaid()
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      darkMode: colors.darkMode ?? false,
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      themeVariables: { ...colors, fontSize: '16px' },
    })
    const id = nextMermaidId(theme)
    const result = await mermaid.render(id, source)
    if (mermaidSvgCache.size >= MERMAID_CACHE_MAX) {
      const oldest = mermaidSvgCache.keys().next().value
      if (oldest !== undefined) mermaidSvgCache.delete(oldest)
    }
    mermaidSvgCache.set(cacheKey, { id, svg: result.svg })
    return result.svg
  })
  mermaidQueue = task.catch(() => undefined)
  return task
}
