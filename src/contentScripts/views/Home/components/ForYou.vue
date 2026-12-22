<script setup lang="ts">
import { onKeyStroke } from '@vueuse/core'

import VideoCardSkeleton from '~/components/VideoCard/VideoCardSkeleton.vue'
import { useBewlyApp } from '~/composables/useAppProvider'
import { FilterType, useFilter } from '~/composables/useFilter'
import { LanguageType } from '~/enums/appEnums'
import type { GridLayoutType } from '~/logic'
import { accessKey, accessKeyReady, settings } from '~/logic'
import type { AppForYouResult, Item as AppVideoItem } from '~/models/video/appForYou'
import { Type as ThreePointV2Type } from '~/models/video/appForYou'
import type { Item as VideoItem } from '~/models/video/forYou'
import api from '~/utils/api'
import { TVAppKey } from '~/utils/authProvider'
import { isVerticalVideo } from '~/utils/uriParse'

import { getWebPage, requestFeed } from '../feed'

const props = defineProps<{
  gridLayout: GridLayoutType
}>()

const emit = defineEmits<{
  (e: 'beforeLoading'): void
  (e: 'afterLoading'): void
}>()

const filterFunc = useFilter(
  ['is_followed'],
  [FilterType.duration, FilterType.viewCount, FilterType.title, FilterType.user, FilterType.user],
  [['duration'], ['stat', 'view'], ['title'], ['owner', 'name'], ['owner', 'mid']],
)
const appFilterFunc = useFilter(
  ['bottom_rcmd_reason'],
  [FilterType.filterOutVerticalVideos, FilterType.duration, FilterType.viewCountStr, FilterType.title, FilterType.user, FilterType.user],
  [['uri'], ['player_args', 'duration'], ['cover_left_text_1'], ['title'], ['mask', 'avatar', 'text'], ['mask', 'avatar', 'up_id']],
)

const gridClass = computed((): string => {
  if (props.gridLayout === 'adaptive')
    return 'grid-adaptive'
  if (props.gridLayout === 'twoColumns')
    return 'grid-two-columns'
  return 'grid-one-column'
})

const videoList = shallowReactive<VideoItem[]>([])
const appVideoList = shallowReactive<AppVideoItem[]>([])
const isLoading = ref(false)
const needToLoginFirst = ref(false)
const noMoreContent = ref<boolean>(false)
const { handleReachBottom, handlePageRefresh, haveScrollbar } = useBewlyApp()
const activatedAppVideo = ref<AppVideoItem | null>()
const showDislikeDialog = ref<boolean>(false)
const selectedDislikeReason = ref<number>(1)

onKeyStroke((e: KeyboardEvent) => {
  if (showDislikeDialog.value) {
    const dislikeReasons = activatedAppVideo.value?.three_point_v2?.find(option => option.type === ThreePointV2Type.Dislike)?.reasons || []

    if (e.key >= '0' && e.key <= '9') {
      e.preventDefault()
      dislikeReasons.forEach((reason) => {
        if (dislikeReasons[Number(e.key) - 1] && reason.id === dislikeReasons[Number(e.key) - 1].id)
          selectedDislikeReason.value = reason.id
      })
    }
    else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const currentIndex = dislikeReasons.findIndex(reason => selectedDislikeReason.value === reason.id)
      if (currentIndex > 0)
        selectedDislikeReason.value = dislikeReasons[currentIndex - 1].id
    }
    else if (e.key === 'ArrowDown') {
      e.preventDefault()
      const currentIndex = dislikeReasons.findIndex(reason => selectedDislikeReason.value === reason.id)
      if (currentIndex < dislikeReasons.length - 1)
        selectedDislikeReason.value = dislikeReasons[currentIndex + 1].id
    }
  }
})

let generation = 0
let active = true
let appIndex = 1
let webIndex = 1
const loadFailed = ref(false)
const needsMore = ref(false)
const empty = computed(() => !videoList.length && !appVideoList.length)

watch(() => settings.value.recommendationMode, initData)

onMounted(() => {
  initPageAction()
  initData()
})

onDeactivated(() => {
  active = false
})

onActivated(() => {
  if (active)
    return
  active = true
  initPageAction()
  if (isLoading.value)
    emit('beforeLoading')
})

onBeforeUnmount(() => {
  generation++
})

function initData() {
  generation++
  videoList.length = 0
  appVideoList.length = 0
  appIndex = 1
  needToLoginFirst.value = false
  noMoreContent.value = false
  return getData()
}

function initPageAction() {
  handleReachBottom.value = () => {
    if (!isLoading.value && !noMoreContent.value && !needToLoginFirst.value && !loadFailed.value && !needsMore.value)
      return getData()
  }
  handlePageRefresh.value = () => {
    if (!isLoading.value)
      return initData()
  }
}

async function getData() {
  const current = generation
  const web = settings.value.recommendationMode === 'web'
  isLoading.value = true
  loadFailed.value = false
  needsMore.value = false
  if (active)
    emit('beforeLoading')

  try {
    // Publish each page immediately. Only fill an undersized viewport, and
    // stop even if every result is filtered out or the layout isn't ready.
    for (let page = 0; page < 3; page++) {
      const added = web ? await loadWebPage(current) : await loadAppPage(current)
      if (current !== generation || noMoreContent.value || needToLoginFirst.value)
        return
      if (added && await haveScrollbar())
        return
      if (current !== generation)
        return
      if (!active) {
        needsMore.value = true
        return
      }
    }
    needsMore.value = true
  }
  catch {
    if (current === generation)
      loadFailed.value = true
  }
  finally {
    if (current === generation) {
      isLoading.value = false
      if (active)
        emit('afterLoading')
    }
  }
}

function checkPage(code: number, items: unknown) {
  if (code === 62011 || code === -101) {
    needToLoginFirst.value = true
    return false
  }
  if (code !== 0 || !Array.isArray(items) || (!items.length && empty.value))
    throw new Error('Invalid recommendation response')
  noMoreContent.value = items.length === 0
  return !noMoreContent.value
}

async function loadWebPage(current: number) {
  const response = await getWebPage(webIndex)
  if (current !== generation || !checkPage(response.code, response.data?.item))
    return 0

  const items = response.data.item.filter(item =>
    item?.bvid && item.owner && item.stat && item.pic && (!filterFunc.value || filterFunc.value(item)),
  )
  webIndex++
  videoList.push(...items)
  return items.length
}

async function loadAppPage(current: number) {
  await accessKeyReady
  if (current !== generation)
    return 0
  const locale = settings.value.language === LanguageType.Mandarin_TW || settings.value.language === LanguageType.Cantonese ? 'zh-Hant_TW' : 'zh-Hans_CN'
  const response: AppForYouResult = await requestFeed(api.video.getAppRecommendVideos({
    access_key: accessKey.value,
    s_locale: locale,
    c_locate: locale,
    appkey: TVAppKey.appkey,
    idx: appIndex,
  }))
  if (current !== generation || !checkPage(response.code, response.data?.items))
    return 0

  const raw = response.data.items
  const items = raw.filter(item =>
    item?.card_type && !item.card_type.includes('banner') && item.card_type !== 'cm_v1'
    && item.args && item.uri && item.cover && (!appFilterFunc.value || appFilterFunc.value(item)),
  )
  // Advance using the server's last card even if the filter hides it.
  const next = raw[raw.length - 1]?.idx
  if (next == null || next === appIndex)
    noMoreContent.value = true
  else
    appIndex = next
  appVideoList.push(...items)
  return items.length
}

function jumpToLoginPage() {
  location.href = 'https://passport.bilibili.com/login'
}

defineExpose({ initData })
</script>

<template>
  <div>
    <Empty v-if="needToLoginFirst" mt-6 :description="$t('common.please_log_in_first')">
      <Button type="primary" @click="jumpToLoginPage()">
        {{ $t('common.login') }}
      </Button>
    </Empty>

    <div
      v-else
      m="b-0 t-0" relative w-full h-full
      :class="gridClass"
    >
      <template v-if="empty && isLoading">
        <VideoCardSkeleton v-for="i in 10" :key="i" :horizontal="gridLayout !== 'adaptive'" />
      </template>
      <template v-else-if="settings.recommendationMode === 'web'">
        <VideoCard
          v-for="(item, index) in videoList"
          :key="`web-${item.id}-${index}`"
          v-memo="[item, gridLayout]"
          :lazy-cover="index >= 10"
          type="rcmd"
          :video="{
            id: item.id,
            duration: item.duration,
            title: item.title,
            cover: item.pic,
            author: {
              name: item.owner.name,
              authorFace: item.owner.face,
              followed: !!item.is_followed,
              mid: item.owner.mid,
            },
            view: item.stat.view,
            danmaku: item.stat.danmaku,
            publishedTimestamp: item.pubdate,
            bvid: item.bvid,
            cid: item.cid,
          }"
          show-preview
          :horizontal="gridLayout !== 'adaptive'"
          more-btn
        />
      </template>
      <template v-else>
        <VideoCard
          v-for="(item, index) in appVideoList"
          :key="`app-${item.idx}-${index}`"
          v-memo="[item, gridLayout]"
          :lazy-cover="index >= 10"
          type="appRcmd"
          :video="{
            id: item.args.aid ?? 0,
            durationStr: item.cover_right_text,
            title: `${item.title}`,
            cover: `${item.cover}`,
            author: {
              name: item.mask?.avatar?.text,
              authorFace: item.mask?.avatar?.cover || item?.avatar?.cover,
              followed: item?.bottom_rcmd_reason === '已关注' || item?.bottom_rcmd_reason === '已關注',
              mid: item.mask?.avatar?.up_id,
            },
            capsuleText: item?.desc?.split('·')[1],
            bvid: item.bvid,
            viewStr: item.cover_left_text_1,
            danmakuStr: item.cover_left_text_2,
            cid: item?.player_args?.cid,
            goto: item?.goto,
            url: item?.goto === 'bangumi' ? item.uri : '',
            type: item.card_goto === 'bangumi' ? 'bangumi' : isVerticalVideo(item.uri!) ? 'vertical' : 'horizontal',
            threePointV2: item?.three_point_v2,
          }"
          show-preview
          :horizontal="gridLayout !== 'adaptive'"
          more-btn
        />
      </template>
    </div>

    <Loading v-show="isLoading" />
    <div v-if="loadFailed || needsMore" flex="~ col items-center gap-3" p-4 role="status">
      <span v-if="loadFailed">{{ $t('common.feed_error') }}</span>
      <Button type="primary" @click="!isLoading && getData()">
        {{ $t(loadFailed ? 'common.retry' : 'common.view_all') }}
      </Button>
    </div>
    <Empty v-if="noMoreContent" class="pb-4" :description="$t('common.no_more_content')" />
  </div>
</template>

<style lang="scss" scoped>
.grid-adaptive {
  --uno: "grid 2xl:cols-5 xl:cols-4 lg:cols-3 md:cols-2 sm:cols-1 cols-1 gap-5";
}

.grid-two-columns {
  --uno: "grid cols-1 xl:cols-2 gap-4";
}

.grid-one-column {
  --uno: "grid cols-1 gap-4";
}
</style>
