import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, ref } from 'vue'

import { setupApiMsgLstnrs } from '~/background/messageListeners/api'
import ForYou from '~/contentScripts/views/Home/components/ForYou.vue'
import { preloadHomeFeed } from '~/contentScripts/views/Home/feed'
import { HomeSubPage } from '~/contentScripts/views/Home/types'
import { accessKeyReady, originalSettings, settings, settingsReady } from '~/logic'

const { sendMessage, addListener } = vi.hoisted(() => ({
  sendMessage: vi.fn(),
  addListener: vi.fn(),
}))

vi.mock('webextension-polyfill', () => ({
  runtime: { sendMessage },
  default: { runtime: { sendMessage, onMessage: { addListener } } },
  storage: { local: {
    get: async (key: string) => key === 'settings' ? { settings: '{"language":"en"}' } : {},
    set: vi.fn(),
  } },
}))

const host = document.createElement('div')
const handleReachBottom = ref<() => void>()
const handlePageRefresh = ref<() => void>()
const haveScrollbar = vi.fn()
let app: ReturnType<typeof createApp> | undefined

function mount() {
  app = createApp(ForYou, { gridLayout: 'adaptive' })
  app.config.globalProperties.$t = (key: string) => key
  app.provide('BEWLY_APP', { handleReachBottom, handlePageRefresh, haveScrollbar })
  app.component('VideoCard', (props: any) => h('article', props.video.title))
  app.component('Button', {
    render() {
      return h('button', this.$slots.default?.())
    },
  })
  app.component('Empty', (props: any) => h('aside', props.description))
  app.component('Loading', { render: () => h('div') })
  app.mount(host)
}

const item = { id: 1, title: 'web title', bvid: 'BV1', owner: {}, stat: {}, pic: 'cover', duration: 10 }
const page = { code: 0, data: { item: [item] } }
const appPage = { code: 0, data: { items: [
  { idx: 20, card_type: 'video', uri: 'video', cover: 'cover', args: {}, title: 'app title' },
  { idx: 21, card_type: 'cm_v1' },
] } }

async function settle() {
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(async () => {
  await Promise.all([settingsReady, accessKeyReady])
  vi.useFakeTimers()
  sendMessage.mockReset()
  haveScrollbar.mockReset().mockResolvedValue(true)
  settings.value = { ...originalSettings, recommendationMode: 'web', homePageTabVisibilityList: [] }
})

afterEach(() => {
  app?.unmount()
  app = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('handles a cold-start request before any port connects and ignores unrelated messages', async () => {
  const fetch = vi.fn().mockResolvedValue({ json: async () => page })
  vi.stubGlobal('fetch', fetch)
  setupApiMsgLstnrs()
  const listener = addListener.mock.calls[0][0]
  expect(listener({ contentScriptQuery: 'openLinkInBackground' })).toBeUndefined()
  expect(await listener({ contentScriptQuery: 'getRecommendVideos', fresh_idx: 1 })).toEqual(page)
  expect(fetch.mock.calls[0][1].signal).toBeDefined()
})

it('shares the preloaded page, renders without a timer and stops once the viewport is filled', async () => {
  sendMessage.mockResolvedValue(page)
  preloadHomeFeed(settings.value, '')
  expect(sendMessage).toHaveBeenCalledTimes(1)
  mount()
  handleReachBottom.value?.()
  await settle()
  expect(host.textContent).toContain('web title')
  expect(sendMessage).toHaveBeenCalledTimes(1)
})

it('skips preloading other tabs, native home, app mode and other pages', () => {
  preloadHomeFeed({ ...settings.value, useOriginalBilibiliHomepage: true }, '')
  preloadHomeFeed({ ...settings.value, recommendationMode: 'app' }, '')
  preloadHomeFeed({ ...settings.value, homePageTabVisibilityList: [{ visible: true, page: HomeSubPage.Live }] }, '')
  preloadHomeFeed(settings.value, '?page=Search')
  expect(sendMessage).not.toHaveBeenCalled()
})

it('bounds filtered pages and allows an explicit next batch', async () => {
  settings.value.enableFilterByDuration = true
  settings.value.filterByDuration = 60
  sendMessage.mockResolvedValue(page)
  mount()
  await settle()
  handleReachBottom.value?.()
  expect(sendMessage).toHaveBeenCalledTimes(3)
  expect(host.querySelectorAll('article')).toHaveLength(0)
  sendMessage.mockResolvedValue({ code: 0, data: { item: [{ ...item, duration: 100 }] } })
  host.querySelector('button')!.click()
  await settle()
  expect(host.textContent).toContain('web title')
  expect(sendMessage).toHaveBeenCalledTimes(4)
})

it.each([
  [{ code: 62011 }, 'common.please_log_in_first'],
  [{ code: 0, data: { item: [] } }, 'common.feed_error'],
  [{ code: -412 }, 'common.feed_error'],
  [{ code: 0 }, 'common.feed_error'],
])('stops on terminal responses and recovers on refresh (%j)', async (result, expected) => {
  sendMessage.mockResolvedValueOnce(result).mockResolvedValue(page)
  mount()
  await settle()
  handleReachBottom.value?.()
  expect(host.textContent).toContain(expected)
  expect(sendMessage).toHaveBeenCalledTimes(1)
  handlePageRefresh.value?.()
  await settle()
  expect(host.textContent).toContain('web title')
})

it('times out a stuck message, retries once on click and ignores the late result', async () => {
  let resolve!: (value: unknown) => void
  sendMessage.mockImplementationOnce(() => new Promise((finish) => {
    resolve = finish
  })).mockResolvedValue(page)
  preloadHomeFeed(settings.value, '')
  mount()
  await vi.advanceTimersByTimeAsync(9000)
  expect(sendMessage).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain('common.retry')
  host.querySelector('button')!.click()
  await settle()
  resolve({ code: 62011 })
  await settle()
  expect(host.textContent).toContain('web title')
  expect(sendMessage).toHaveBeenCalledTimes(2)
})

it('ignores stale mode responses and uses the raw app cursor without overlapping pages', async () => {
  let resolve!: (value: unknown) => void
  sendMessage.mockImplementationOnce(() => new Promise((finish) => {
    resolve = finish
  })).mockResolvedValueOnce(appPage).mockResolvedValue({ code: 0, data: { items: [] } })
  mount()
  settings.value.recommendationMode = 'app'
  await settle()
  resolve({ code: 62011 })
  await settle()
  expect(host.textContent).toContain('app title')
  expect(sendMessage).toHaveBeenCalledTimes(2)
  handleReachBottom.value?.()
  handleReachBottom.value?.()
  await settle()
  expect(sendMessage).toHaveBeenCalledTimes(3)
  expect(sendMessage.mock.calls[2][0].idx).toBe(21)
})

it('renders the first page while filling the viewport and keeps it through a failed append', async () => {
  haveScrollbar.mockResolvedValueOnce(false)
  let reject!: () => void
  sendMessage.mockResolvedValueOnce(page).mockImplementationOnce(() => new Promise((_, fail) => {
    reject = fail
  })).mockResolvedValue({ code: 0, data: { item: [] } })
  mount()
  await settle()
  expect(sendMessage).toHaveBeenCalledTimes(2)
  expect(host.textContent).toContain('web title')
  reject()
  await settle()
  expect(host.textContent).toContain('common.retry')
  host.querySelector('button')!.click()
  await settle()
  expect(host.textContent).toContain('web title')
  expect(host.textContent).toContain('common.no_more_content')
  expect(sendMessage.mock.calls.map(([request]) => request.fresh_idx)).toEqual([1, 2, 2])
})
