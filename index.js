/**
 * Host half of 峰谷账本. It owns only the `peakValleyCost` projection; the
 * Client module renders the readout and expanded panel.
 */

import { peakValleyCostProjection } from './lib/projection.js'

export const name = 'peak-valley-ledger'
export const inject = ['sessionProjections']

/**
 * Register the projection on this plugin's fiber.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @returns {Promise<void>} Resolves when the projection is registered.
 */
export async function apply(ctx) {
  await ctx.sessionProjections.register(peakValleyCostProjection)
}
