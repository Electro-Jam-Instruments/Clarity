/**
 * Settings > About links to the third-party licences: the
 * THIRD-PARTY-NOTICES.txt every build writes at the app's root, from what it
 * really contains. A Fluent Link, opening the file the page's own host serves.
 */
import React from 'react'
import { render, screen } from '@testing-library/react'

jest.mock('../../src/contexts/ServerContext.jsx', () => ({ useServerContext: () => ({ servers: [], serverStatus: {} }) }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
const { AboutSettings } = require('../../src/components/Settings/AboutSettings.jsx')

it('has a "Third-party licences" link to the notices at the app\'s root', () => {
  render(<AboutSettings />)
  const link = screen.getByRole('link', { name: 'Third-party licences' })
  expect(link).toHaveAttribute('href', '/THIRD-PARTY-NOTICES.txt')
  expect(link).toHaveAttribute('target', '_blank')
})
