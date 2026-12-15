// frontend/src/hooks/useUpdateCheck.js
// Hook to check for available updates via the backend /api/updates endpoint

import { useState, useEffect, useCallback } from 'react'
import { getApiBase } from '../config/api'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'

const DISMISSED_VERSION_KEY = 'updateDismissedVersion'
const LAST_CHECK_KEY = 'updateLastCheckTime'
const CACHED_RESULT_KEY = 'updateCachedResult'
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000 // 24 hours

/**
 * useUpdateCheck - Checks for available updates on mount
 *
 * Calls the existing /api/updates endpoint which checks GitHub releases.
 * Stores dismissed version in localStorage so the banner doesn't reappear
 * until a newer version is available.
 *
 * @returns {{
 *   updateAvailable: boolean,
 *   currentVersion: string|null,
 *   latestVersion: string|null,
 *   releaseUrl: string|null,
 *   releaseName: string|null,
 *   dismissed: boolean,
 *   dismiss: () => void,
 *   loading: boolean,
 *   error: string|null
 * }}
 */
export function useUpdateCheck() {
  const [updateInfo, setUpdateInfo] = useState({
    updateAvailable: false,
    currentVersion: null,
    latestVersion: null,
    releaseUrl: null,
    releaseName: null,
  })
  const [dismissed, setDismissed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  // Check if user already dismissed this version
  const isDismissed = useCallback((version) => {
    try {
      const dismissedVersion = localStorage.getItem(DISMISSED_VERSION_KEY)
      return dismissedVersion === version
    } catch {
      return false
    }
  }, [])

  // Dismiss the current update notification
  const dismiss = useCallback(() => {
    if (updateInfo.latestVersion) {
      try {
        localStorage.setItem(DISMISSED_VERSION_KEY, updateInfo.latestVersion)
      } catch {
        // localStorage unavailable - dismiss for session only
      }
    }
    setDismissed(true)
  }, [updateInfo.latestVersion])

  // Fetch update info on mount (at most once per 24 hours)
  useEffect(() => {
    let cancelled = false

    function applyResult(data) {
      if (cancelled) return
      setUpdateInfo({
        updateAvailable: data.available || false,
        currentVersion: data.current || null,
        latestVersion: data.latest || null,
        releaseUrl: data.url || null,
        releaseName: data.name || null,
      })
      if (data.available && data.latest && isDismissed(data.latest)) {
        setDismissed(true)
      }
    }

    async function checkForUpdates() {
      // Check if we have a recent cached result (< 24 hours old)
      try {
        const lastCheck = parseInt(localStorage.getItem(LAST_CHECK_KEY), 10)
        if (lastCheck && (Date.now() - lastCheck) < CHECK_INTERVAL_MS) {
          const cached = JSON.parse(localStorage.getItem(CACHED_RESULT_KEY))
          if (cached) {
            applyResult(cached)
            setLoading(false)
            logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'update_check.cached',
              'Using cached update check result', { age_hours: Math.round((Date.now() - lastCheck) / 3600000) })
            return
          }
        }
      } catch {
        // Cache read failed — fall through to fresh check
      }

      try {
        const apiBase = getApiBase()
        const response = await fetch(`${apiBase}/api/updates`)

        if (!response.ok) {
          throw new Error(`Server returned ${response.status}`)
        }

        const data = await response.json()

        // Cache the result with timestamp
        try {
          localStorage.setItem(LAST_CHECK_KEY, String(Date.now()))
          localStorage.setItem(CACHED_RESULT_KEY, JSON.stringify(data))
        } catch {
          // localStorage full or unavailable — still use the result
        }

        applyResult(data)

        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'update_check.complete',
          data.available
            ? `Update available: ${data.current} → ${data.latest}`
            : `Up to date: ${data.current}`,
          { current: data.current, latest: data.latest, available: data.available }
        )
      } catch (err) {
        if (cancelled) return
        setError(err.message)
        logger.warn(LOG_CATEGORIES.APP_LIFECYCLE, 'update_check.failed',
          'Update check failed (non-blocking)', { error: err.message }
        )
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    checkForUpdates()

    return () => {
      cancelled = true
    }
  }, [isDismissed])

  return {
    ...updateInfo,
    dismissed,
    dismiss,
    loading,
    error,
  }
}

export default useUpdateCheck
