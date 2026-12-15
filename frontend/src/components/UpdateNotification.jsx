import React, { useEffect } from 'react'
import { MessageBar, MessageBarBody, MessageBarTitle, Button, Link } from '@fluentui/react-components'
import { ArrowSync24Regular, Dismiss24Regular } from '@fluentui/react-icons'
import './UpdateNotification.css'
import { announce } from '../services/liveRegion'

/**
 * UpdateNotification - Banner shown when a newer version is available
 *
 * Accessibility:
 * - Announced once, politely, through the one live region when it appears
 * - Keyboard accessible dismiss button and changelog link
 * - Clear, concise text describing what's available
 *
 * @param {Object} props
 * @param {string} props.currentVersion - Currently running version
 * @param {string} props.latestVersion - Latest available version
 * @param {string} props.releaseUrl - URL to the GitHub release page
 * @param {string} props.releaseName - Name of the release
 * @param {Function} props.onDismiss - Callback when dismiss button is clicked
 */
export const UpdateNotification = ({
  currentVersion,
  latestVersion,
  releaseUrl,
  releaseName,
  onDismiss
}) => {
  useEffect(() => {
    announce(`Update available: version ${latestVersion}. You are running ${currentVersion}.`)
  }, [latestVersion, currentVersion])

  return (
    <MessageBar
      intent="info"
      className="update-notification"
    >
      <MessageBarBody>
        <div className="update-notification-content">
          <div className="update-notification-icon">
            <ArrowSync24Regular />
          </div>
          <div className="update-notification-text">
            <MessageBarTitle className="update-notification-title">
              Update Available
            </MessageBarTitle>
            <p className="update-notification-message">
              Version <strong>{latestVersion}</strong> is available
              {releaseName && releaseName !== `v${latestVersion}` && (
                <> &mdash; {releaseName}</>
              )}
              . You are running <strong>{currentVersion}</strong>.
            </p>
          </div>
          <div className="update-notification-actions">
            {releaseUrl && (
              <Link
                href={releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="update-notification-link"
                aria-label={`View release notes for version ${latestVersion} (opens in new tab)`}
              >
                View release
              </Link>
            )}
            <Button
              appearance="subtle"
              icon={<Dismiss24Regular />}
              onClick={onDismiss}
              aria-label="Dismiss update notification"
              className="update-notification-dismiss"
            />
          </div>
        </div>
      </MessageBarBody>
    </MessageBar>
  )
}

export default UpdateNotification
