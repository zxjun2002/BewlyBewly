import type {
  MaybeRef,
  RemovableRef,
  StorageLikeAsync,
  UseStorageAsyncOptions,
} from '@vueuse/core'
import {
  useStorageAsync,
} from '@vueuse/core'
import { storage } from 'webextension-polyfill'

const storageLocal: StorageLikeAsync = {
  removeItem(key: string) {
    return storage.local.remove(key)
  },

  setItem(key: string, value: string) {
    return storage.local.set({ [key]: value })
  },

  async getItem(key: string) {
    return (await storage.local.get(key))[key]
  },
}

export function useStorageLocal<T>(key: string, initialValue: MaybeRef<T>, options?: UseStorageAsyncOptions<T>): RemovableRef<T> {
  return useStorageAsync(key, initialValue, storageLocal, options)
}

// VueUse reads and deserializes these values asynchronously. Wait for the first
// read and its serializer microtasks before using the saved homepage preferences.
export function useStartupStorage<T>(key: string, initialValue: T, options?: UseStorageAsyncOptions<T>) {
  let finish!: () => void
  const ready = new Promise<void>((resolve) => {
    finish = resolve
  })
  const value = useStorageAsync<T>(key, initialValue, {
    ...storageLocal,
    async getItem(key) {
      try {
        return await storageLocal.getItem(key)
      }
      finally {
        setTimeout(finish, 0)
      }
    },
  }, options)
  return { value, ready }
}
