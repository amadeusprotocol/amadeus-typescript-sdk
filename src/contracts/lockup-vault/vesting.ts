/**
 * Vesting grants (`type` = `"vest"`): released linearly per epoch from `mature_epoch`
 * to `vest_end_epoch`, withdrawn with `LockupVault.claim(index)`. Mirrors the node.
 */

import { flatToAma } from './summary'
import type { LockupVaultEntry, VestingSummary } from './types'

/**
 * Amount vested at an epoch, with the node's integer floor division.
 *
 * Nothing before `startEpoch`, everything from `endEpoch` on, linear in between.
 * When `startEpoch === endEpoch` the whole amount unlocks at once.
 *
 * @example
 * ```ts
 * vestedAtEpoch(1_000n, 100, 200, 150) // 500n
 * ```
 */
export function vestedAtEpoch(
	amountFlat: bigint,
	startEpoch: number,
	endEpoch: number,
	epoch: number
): bigint {
	// The node's epoch is a whole number; BigInt() would throw on a fractional one.
	const wholeEpoch = Math.floor(epoch)
	if (wholeEpoch < startEpoch) return 0n
	if (wholeEpoch >= endEpoch) return amountFlat
	return (amountFlat * BigInt(wholeEpoch - startEpoch)) / BigInt(endEpoch - startEpoch)
}

const EMPTY_VESTING_SUMMARY: VestingSummary = {
	grantedFlat: 0n,
	heldFlat: 0n,
	held: 0,
	lockedFlat: 0n,
	locked: 0,
	vestedFlat: 0n,
	claimableFlat: 0n,
	claimable: 0,
	claimedFlat: 0n,
	claimed: 0,
	vaultCount: 0,
	notStartedCount: 0,
	fullyVestedCount: 0,
	earliestStartEpoch: null,
	latestEndEpoch: null
}

type VestingVaultEntry = LockupVaultEntry & { vestEndEpoch: number }

function isVestingVault(vault: LockupVaultEntry): vault is VestingVaultEntry {
	return vault.isVesting && vault.vestEndEpoch !== null
}

function minEpoch(current: number | null, candidate: number): number {
	return current === null ? candidate : Math.min(current, candidate)
}

function maxEpoch(current: number | null, candidate: number): number {
	return current === null ? candidate : Math.max(current, candidate)
}

/**
 * Roll an account's vesting grants up into one position.
 *
 * Takes every vault of the account; staking vaults are ignored, so the same list
 * can feed both this and `summarizeLockupVaults`. Values are as of the epoch the
 * vaults were parsed against.
 *
 * @example
 * ```ts
 * const vesting = summarizeVestingVaults(vaults)
 * console.log(`Locked ${vesting.locked} AMA, claimable now ${vesting.claimable} AMA`)
 * ```
 */
export function summarizeVestingVaults(vaults: readonly LockupVaultEntry[]): VestingSummary {
	const totals = vaults.filter(isVestingVault).reduce<VestingSummary>(
		(summary, vault) => ({
			...summary,
			grantedFlat: summary.grantedFlat + vault.principalFlat,
			heldFlat: summary.heldFlat + vault.heldFlat,
			lockedFlat: summary.lockedFlat + vault.heldFlat - vault.claimableFlat,
			vestedFlat: summary.vestedFlat + vault.vestedFlat,
			claimableFlat: summary.claimableFlat + vault.claimableFlat,
			claimedFlat: summary.claimedFlat + vault.claimedFlat,
			vaultCount: summary.vaultCount + 1,
			notStartedCount: summary.notStartedCount + (vault.isMatured ? 0 : 1),
			fullyVestedCount:
				summary.fullyVestedCount + (vault.vestedFlat >= vault.principalFlat ? 1 : 0),
			earliestStartEpoch: minEpoch(summary.earliestStartEpoch, vault.matureEpoch),
			latestEndEpoch: maxEpoch(summary.latestEndEpoch, vault.vestEndEpoch)
		}),
		EMPTY_VESTING_SUMMARY
	)

	return {
		...totals,
		held: flatToAma(totals.heldFlat),
		locked: flatToAma(totals.lockedFlat),
		claimable: flatToAma(totals.claimableFlat),
		claimed: flatToAma(totals.claimedFlat)
	}
}
