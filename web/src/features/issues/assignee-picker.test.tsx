import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import type { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { JSDOM } from 'jsdom'
import { act, Suspense } from 'react'
import type { createRoot, Root } from 'react-dom/client'
import type { issueQuery } from '../../api/queries'
import type { Agent, Issue } from '../../api/tracker'
import { trackerRoutes } from '../../dev/mock-tracker'
import type { I18nProvider } from '../../i18n'
import { ergoInputSHA256 } from '../../model/ergo'
import type { AssigneePicker } from './properties'
import type { ReferenceProvider } from './use-reference'

// The real picker and dialog against the in-repo mock.
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://tracker.test/', pretendToBeVisual: true })
type App = {
  createRoot: typeof createRoot
  QueryClient: typeof QueryClient
  QueryClientProvider: typeof QueryClientProvider
  useQuery: typeof useQuery
  issueQuery: typeof issueQuery
  I18nProvider: typeof I18nProvider
  AssigneePicker: typeof AssigneePicker
  ReferenceProvider: typeof ReferenceProvider
}
let app: App

const DESCRIPTION = '1行目\n- <b>raw</b> ![shot](/files/a.png) 🧪\n'
type Sent = { method: string; path: string; body: unknown }
let sent: Sent[] = []

/** The mock server, called directly (another person's write) or through the page's `fetch`. */
async function serve(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input, 'http://tracker.test')
  return (await trackerRoutes(new Request(url, init), url)) ?? new Response(null, { status: 404 })
}
async function server<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await serve(`/api/tracker/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) })
  expect(response.ok).toBe(true)
  return (await response.json()) as T
}
const stored = () => server<Issue>('GET', '/issues/APT-2')
const writes = () => sent.filter((request) => request.method !== 'GET')

const DOM_NAMES = ['document', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'NodeFilter', 'MutationObserver', 'Event', 'CustomEvent']
const globals: Record<string, unknown> = {
  window: dom.window,
  ...Object.fromEntries(DOM_NAMES.map((name) => [name, Reflect.get(dom.window, name)])),
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
  cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  CSS: { escape: (value: string) => value },
  IS_REACT_ACT_ENVIRONMENT: true,
  fetch: (input: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? 'GET', path: input, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
    return serve(input, init)
  },
}
const saved = Object.getOwnPropertyDescriptors(globalThis) as Record<string, PropertyDescriptor | undefined>

beforeAll(async () => {
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  // Not static: Radix and React Query decide while loading whether a DOM exists, so they load after it is installed.
  app = { ...(await import('react-dom/client')), ...(await import('@tanstack/react-query')), ...(await import('../../api/queries')), ...(await import('../../i18n')), ...(await import('./properties')), ...(await import('./use-reference')) }
})
afterAll(() => {
  dom.window.close()
  for (const key of Object.keys(globals)) {
    const before = saved[key]
    if (before) Object.defineProperty(globalThis, key, before)
    else Reflect.deleteProperty(globalThis, key)
  }
})

let root: Root
let client: QueryClient
let agents: Agent[]
const subOf = (handle: string) => `agent:${agents.find((agent) => agent.handle === handle)!.id}`

beforeEach(async () => {
  await server('POST', '/__mock/reset', { ergo: 'claude' })
  const issue = await stored()
  await server('PATCH', `/issues/${issue.id}`, { description: DESCRIPTION })
  agents = (await server<{ items: Agent[] }>('GET', '/agents')).items
  sent = []
  client = new app.QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
})
afterEach(async () => {
  await act(async () => root.unmount())
  // Radix hands focus back in a timer after unmount.
  await settle()
  client.clear()
  document.body.replaceChildren()
})

const settle = () =>
  act(async () => {
    await Bun.sleep(5)
  })
async function until<T>(read: () => T | null | undefined | false): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = read()
    if (value) return value
    await settle()
  }
  throw new Error(`timed out; page: ${document.body.textContent}`)
}
const click = (element: HTMLElement) =>
  act(async () => {
    element.click()
  })
const button = (text: string) => [...document.querySelectorAll('button')].find((candidate) => candidate.textContent === text)
const option = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((candidate) => candidate.textContent?.startsWith(name))
const disclosed = (part: 'title' | 'description') => document.querySelector(`[data-disclosed="${part}"]`)?.textContent
const CONFIRM = 'Send and delegate'

function Harness({ variant }: { variant: 'row' | 'chip' }) {
  const issue = app.useQuery(app.issueQuery('APT-2')).data
  if (!issue) return null
  return variant === 'row' ? <app.AssigneePicker issue={issue} variant="row" /> : <app.AssigneePicker issue={issue} />
}

/** Renders the picker and opens its list; returns the trigger. */
async function openPicker(variant: 'row' | 'chip'): Promise<HTMLElement> {
  const container = document.body.appendChild(document.createElement('div'))
  root = app.createRoot(container)
  await act(async () =>
    root.render(
      <app.I18nProvider language="en">
        <app.QueryClientProvider client={client}>
          <Suspense fallback={null}>
            <app.ReferenceProvider>
              <Harness variant={variant} />
            </app.ReferenceProvider>
          </Suspense>
        </app.QueryClientProvider>
      </app.I18nProvider>
    )
  )
  const trigger = await until(() => container.querySelector('button'))
  await click(trigger)
  return trigger
}
async function openDisclosure(): Promise<HTMLElement> {
  const trigger = await openPicker('row')
  await click(await until(() => option('Claude')))
  await until(() => button(CONFIRM)?.disabled === false)
  return trigger
}

describe('assigning an agent with a disclosure', () => {
  test('picking it shows the exact text and sends nothing; cancel keeps it that way and returns focus', async () => {
    const before = await stored()
    const trigger = await openDisclosure()
    expect(disclosed('title')).toBe(before.title)
    expect(disclosed('description')).toBe(DESCRIPTION)
    await click(button('Cancel')!)
    await until(() => !button(CONFIRM))
    await until(() => document.activeElement === trigger)
    expect(writes()).toEqual([])
    expect((await stored()).assignee).toEqual(before.assignee)
  })

  test('confirming sends one PATCH with the shown revision and its digest', async () => {
    const before = await stored()
    await openDisclosure()
    await click(button(CONFIRM)!)
    await until(() => !button(CONFIRM))
    expect(writes()).toEqual([
      {
        method: 'PATCH',
        path: `/api/tracker/v1/issues/${before.id}`,
        body: { assigneeSub: subOf('claude'), expectedUpdatedAt: before.updatedAt, ergoInputSHA256: await ergoInputSHA256(before.title, DESCRIPTION) },
      },
    ])
    expect((await stored()).assignee?.sub).toBe(subOf('claude'))
  })

  test('a change that arrives while it is open blocks sending until the new text is shown', async () => {
    const before = await stored()
    await openDisclosure()
    const changed = await server<Issue>('PATCH', `/issues/${before.id}`, { description: 'Replaced text' })
    await act(() => client.invalidateQueries({ queryKey: app.issueQuery('APT-2').queryKey }))
    const reload = await until(() => button('Load latest'))
    expect(button(CONFIRM)!.disabled).toBe(true)
    await click(button(CONFIRM)!)
    expect(writes()).toEqual([])
    expect(disclosed('description')).toBe(DESCRIPTION)

    await click(reload)
    expect(disclosed('description')).toBe('Replaced text')
    await until(() => button(CONFIRM)?.disabled === false)
    await click(button(CONFIRM)!)
    await until(() => !button(CONFIRM))
    expect(writes().map((request) => request.body)).toEqual([
      { assigneeSub: subOf('claude'), expectedUpdatedAt: changed.updatedAt, ergoInputSHA256: await ergoInputSHA256(before.title, 'Replaced text') },
    ])
  })

  test('a change this page has not seen is refused by the server and has to be read before trying again', async () => {
    const before = await stored()
    await openDisclosure()
    await server('PATCH', `/issues/${before.id}`, { title: 'Renamed meanwhile' })
    await click(button(CONFIRM)!)
    await until(() => button('Load latest'))
    expect(button(CONFIRM)!.disabled).toBe(true)
    expect(writes()).toHaveLength(1)
    expect((await stored()).assignee).toEqual(before.assignee)
  })

  test('without a digest there is nothing to confirm', async () => {
    const digest = spyOn(crypto.subtle, 'digest').mockImplementation(() => Promise.reject(new Error('unavailable')))
    try {
      await openPicker('row')
      await click(await until(() => option('Claude')))
      await until(() => document.body.textContent?.includes("Can't verify what would be sent"))
      expect(button(CONFIRM)!.disabled).toBe(true)
      await click(button(CONFIRM)!)
      expect(writes()).toEqual([])
    } finally {
      digest.mockRestore()
    }
  })

  test('list and board chips do not offer it, even with the whole issue at hand', async () => {
    await openPicker('chip')
    const claude = await until(() => option('Claude'))
    expect(claude.getAttribute('aria-disabled')).toBe('true')
    await click(claude)
    await settle()
    expect(button(CONFIRM)).toBeUndefined()
    expect(writes()).toEqual([])
  })
})

test('other agents are assigned at once, without a dialog or a digest', async () => {
  await openPicker('row')
  await click(await until(() => option('Astra')))
  await until(() => writes().length > 0)
  expect(button(CONFIRM)).toBeUndefined()
  expect(writes().map((request) => request.body)).toEqual([{ assigneeSub: subOf('astra') }])
  expect((await stored()).assignee?.sub).toBe(subOf('astra'))
})
