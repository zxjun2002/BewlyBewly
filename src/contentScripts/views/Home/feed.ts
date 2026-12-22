import { AppPage } from '~/enums/appEnums'
import type { Settings } from '~/logic'
import type { forYouResult } from '~/models/video/forYou'
import api from '~/utils/api'

import { HomeSubPage } from './types'

const PAGE_SIZE = 30

// Bound the UI wait even when the runtime message itself never settles.
// The worker aborts the actual feed fetch after 8 seconds.
export async function requestFeed<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Feed timed out')), 9000)
      }),
    ])
  }
  finally {
    clearTimeout(timer)
  }
}

async function requestWebPage(index: number): Promise<forYouResult> {
  return requestFeed(api.video.getRecommendVideos({ fresh_idx: index, ps: PAGE_SIZE }))
}

// One use, in this document only. Never persist recommendations across accounts.
let firstPage: Promise<forYouResult | undefined> | undefined

export function preloadHomeFeed(settings: Settings, search: string) {
  if (settings.useOriginalBilibiliHomepage || settings.recommendationMode !== 'web' || firstPage)
    return
  const page = new URLSearchParams(search).get('page') || settings.dockItemsConfig.find(item => item.visible)?.page || AppPage.Home
  const tab = settings.homePageTabVisibilityList.find(item => item.visible)?.page || HomeSubPage.ForYou
  if (page !== AppPage.Home || tab !== HomeSubPage.ForYou || settings.dockItemsConfig.find(item => item.page === AppPage.Home)?.useOriginalBiliPage)
    return

  const pending = requestWebPage(1).catch(() => undefined)
  firstPage = pending
  setTimeout(() => {
    if (firstPage === pending)
      firstPage = undefined
  }, 15000)
}

export async function getWebPage(index: number) {
  const pending = firstPage
  firstPage = undefined
  if (index === 1 && pending) {
    const result = await pending
    if (!result)
      throw new Error('Homepage request failed')
    return result
  }
  return requestWebPage(index)
}
