import { afterEach, describe, expect, it, vi } from 'vitest'

import {
	decodeLockupVaultRecord,
	epochsToMonths,
	isLockupVaultTier,
	isLockupVaultType,
	LOCKUP_VAULT_TYPES,
	parseLockupVaultEntries,
	parseLockupVaultEntry,
	summarizeLockupVaults,
	summarizeVestingVaults,
	vestedAtEpoch
} from '../contracts/lockup-vault'
import { toBase58 } from '../encoding'
import { AmadeusSDK } from '../sdk'
import { encode } from '../serialization'
import type { SerializableValue } from '../types'

const fromHex = (hex: string) =>
	Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16))
const enc = (text: string) => new TextEncoder().encode(text)

// Mainnet vault values read at epoch 941 (node v1.6.7). Field bytes differ only in amount/end.
const VEST_HEAD = '07010e0501047479706505010476657374050106616d6f756e7403'
const VEST_MID =
	'050107616363727565640300050107636c61696d65640300050108726174655f627073030005010976616c696461746f720005010c6d61747572655f65706f63680302068105010d637265617465645f65706f6368030203a805010e7061796f75745f616464726573730005010e766573745f656e645f65706f636803'
const VEST_TAIL =
	'05010f756e6c6f636b5f61745f65706f63680005011176616c696461746f725f70656e64696e6700050112756e6c6f636b5f73746172745f65706f63680005011776616c696461746f725f70656e64696e675f65706f636800'

/** 6CGfDu5E…'s vault #859: 87,523.78 AMA vesting from epoch 1665 to 4154. */
const VAULT_859 = fromHex(`${VEST_HEAD}064f9a37908f71${VEST_MID}02103a${VEST_TAIL}`)
/** 5oXsrSud…'s vault #2874: vesting from epoch 1665 to 2910. */
const VAULT_2874 = fromHex(`${VEST_HEAD}070b287c7a75478a${VEST_MID}020b5e${VEST_TAIL}`)
/** 69TDon8K…'s vault #3273: start == end == 1665, unlocks in full. */
const VAULT_3273 = fromHex(`${VEST_HEAD}08041975b1b5bb1993${VEST_MID}020681${VEST_TAIL}`)

const AMOUNT_859 = 87_523_775_778_673n
const AMOUNT_2874 = 3_140_739_839_379_338n
const AMOUNT_3273 = 295_396_656_688_077_203n

interface VaultFields {
	type?: string
	amount?: bigint
	rate_bps?: bigint
	mature_epoch?: bigint
	vest_end_epoch?: bigint
	claimed?: bigint
	validator?: Uint8Array
}

/** Encode a vault the way `Vault::to_term` does; vest fields only when given. */
function encodeVault(fields: VaultFields = {}): Uint8Array {
	const pairs: Array<[SerializableValue, SerializableValue]> = [
		[enc('type'), enc(fields.type ?? '6m')],
		[enc('amount'), fields.amount ?? 1_000_000_000_000n],
		[enc('accrued'), 0n],
		[enc('rate_bps'), fields.rate_bps ?? 1000n],
		[enc('created_epoch'), 760n],
		[enc('mature_epoch'), fields.mature_epoch ?? 1072n],
		[enc('payout_address'), null],
		[enc('validator'), fields.validator ?? null],
		[enc('validator_pending'), null],
		[enc('validator_pending_epoch'), null],
		[enc('unlock_start_epoch'), null],
		[enc('unlock_at_epoch'), null]
	]
	const vestPairs: Array<[SerializableValue, SerializableValue]> =
		fields.vest_end_epoch === undefined
			? []
			: [
					[enc('vest_end_epoch'), fields.vest_end_epoch],
					[enc('claimed'), fields.claimed ?? 0n]
				]
	return encode(new Map([...pairs, ...vestPairs]))
}

const vestVault = (fields: VaultFields) =>
	encodeVault({ type: 'vest', rate_bps: 0n, mature_epoch: 100n, vest_end_epoch: 200n, ...fields })

const parseAt = (value: Uint8Array, currentEpoch: number, index = 1) =>
	parseLockupVaultEntry([enc(String(index)), value], { currentEpoch })

describe('vault types', () => {
	it('knows vest as a vault type without making it a staking tier', () => {
		expect(isLockupVaultType('vest')).toBe(true)
		expect(isLockupVaultType('12m')).toBe(true)
		expect(isLockupVaultTier('vest')).toBe(false)
		expect(LOCKUP_VAULT_TYPES).toEqual(['og', '3m', '6m', '12m', 'vest'])
	})

	it('converts epochs to 30-day months', () => {
		expect(Math.round(epochsToMonths(4154 - 1665))).toBe(48)
		expect(epochsToMonths(51.84)).toBeCloseTo(1, 10)
	})
})

describe('vestedAtEpoch', () => {
	it('vests nothing before the start', () => {
		expect(vestedAtEpoch(1_000n, 100, 200, 0)).toBe(0n)
		expect(vestedAtEpoch(1_000n, 100, 200, 99)).toBe(0n)
		expect(vestedAtEpoch(1_000n, 100, 200, 100)).toBe(0n)
	})

	it('vests linearly with floor division in between', () => {
		expect(vestedAtEpoch(1_000n, 100, 200, 150)).toBe(500n)
		expect(vestedAtEpoch(1_000n, 100, 400, 101)).toBe(3n)
		expect(vestedAtEpoch(1_000n, 100, 200, 199)).toBe(990n)
	})

	it('vests everything exactly at the end and after it', () => {
		expect(vestedAtEpoch(1_000n, 100, 200, 200)).toBe(1_000n)
		expect(vestedAtEpoch(1_000n, 100, 200, 5_000)).toBe(1_000n)
	})

	it('unlocks in full at the start when start == end', () => {
		expect(vestedAtEpoch(1_000n, 1665, 1665, 1664)).toBe(0n)
		expect(vestedAtEpoch(1_000n, 1665, 1665, 1665)).toBe(1_000n)
	})

	it('stays exact above 2^53 atomic units', () => {
		expect(vestedAtEpoch(AMOUNT_3273 * 2n, 0, 2, 1)).toBe(AMOUNT_3273)
	})

	it('floors a fractional epoch instead of throwing', () => {
		expect(vestedAtEpoch(1_000n, 100, 200, 150.7)).toBe(500n)
		expect(vestedAtEpoch(1_000n, 100, 200, 99.9)).toBe(0n)
	})
})

describe('decodeLockupVaultRecord with vesting fields', () => {
	it('reads vest_end_epoch and claimed from a real vesting vault', () => {
		const record = decodeLockupVaultRecord(VAULT_859)
		expect(record.type).toBe('vest')
		expect(record.amount).toBe(AMOUNT_859)
		expect(record.mature_epoch).toBe(1665n)
		expect(record.vest_end_epoch).toBe(4154n)
		expect(record.claimed).toBe(0n)
		expect(record.rate_bps).toBe(0n)
	})

	it('leaves them empty on a staking vault, which has neither field', () => {
		const record = decodeLockupVaultRecord(encodeVault())
		expect(record.vest_end_epoch).toBeNull()
		expect(record.claimed).toBe(0n)
	})
})

describe('parseLockupVaultEntry for vesting vaults', () => {
	it('reads the bug-report vault as a not-yet-started 48-month grant', () => {
		const vault = parseAt(VAULT_859, 941, 859)
		expect(vault.index).toBe(859)
		expect(vault.tier).toBe('vest')
		expect(vault.isVesting).toBe(true)
		expect(vault.vestEndEpoch).toBe(4154)
		expect(vault.matureEpoch).toBe(1665)
		expect(vault.vestMonths).toBe(48)
		expect(vault.vestedFlat).toBe(0n)
		expect(vault.claimableFlat).toBe(0n)
		expect(vault.claimedFlat).toBe(0n)
		expect(vault.heldFlat).toBe(AMOUNT_859)
		expect(vault.epochYieldFlat).toBe(0n)
	})

	it('reads the other real schedules', () => {
		expect(parseAt(VAULT_2874, 941).vestMonths).toBe(24)
		expect(parseAt(VAULT_3273, 941).vestMonths).toBe(0)
		expect(parseAt(VAULT_3273, 1665).claimableFlat).toBe(AMOUNT_3273)
	})

	it('rounds vestMonths to the nearest month', () => {
		expect(
			parseAt(vestVault({ mature_epoch: 100n, vest_end_epoch: 180n }), 50).vestMonths
		).toBe(2)
	})

	it('keeps vestMonths 0 for unlocks-in-full only, never for a short gradual schedule', () => {
		expect(
			parseAt(vestVault({ mature_epoch: 100n, vest_end_epoch: 120n }), 50).vestMonths
		).toBe(1)
		expect(
			parseAt(vestVault({ mature_epoch: 100n, vest_end_epoch: 100n }), 50).vestMonths
		).toBe(0)
	})

	it('resolves vested and claimable against the reference epoch', () => {
		const vault = parseAt(vestVault({ amount: 1_000n }), 150)
		expect(vault.vestedFlat).toBe(500n)
		expect(vault.claimableFlat).toBe(500n)
		expect(vault.heldFlat).toBe(1_000n)
	})

	it('subtracts what was already claimed', () => {
		const vault = parseAt(vestVault({ amount: 1_000n, claimed: 300n }), 150)
		expect(vault.claimedFlat).toBe(300n)
		expect(vault.claimableFlat).toBe(200n)
		expect(vault.heldFlat).toBe(700n)
	})

	it('never reports a negative claimable', () => {
		const vault = parseAt(vestVault({ amount: 1_000n, claimed: 600n }), 150)
		expect(vault.claimableFlat).toBe(0n)
	})

	it('keeps staking vaults free of vesting values', () => {
		const vault = parseAt(encodeVault({ amount: 5_000n }), 941)
		expect(vault.isVesting).toBe(false)
		expect(vault.vestEndEpoch).toBeNull()
		expect(vault.vestMonths).toBeNull()
		expect(vault.vestedFlat).toBe(0n)
		expect(vault.claimableFlat).toBe(0n)
		expect(vault.heldFlat).toBe(5_000n)
	})
})

describe('staking and vesting split', () => {
	const vaults = parseLockupVaultEntries(
		[
			[enc('1'), encodeVault({ amount: 1_000_000_000_000n, rate_bps: 1000n })],
			[enc('859'), VAULT_859],
			[enc('2874'), VAULT_2874]
		],
		{ currentEpoch: 941 }
	)

	it('leaves vesting vaults out of every staking figure', () => {
		const summary = summarizeLockupVaults(vaults)
		expect(summary.totalStakedFlat).toBe(1_000_000_000_000n)
		expect(summary.vaultCount).toBe(1)
		expect(summary.lockedCount).toBe(1)
		expect(summary.weightedApyBps).toBe(1000)
		expect(summary.nextMatureEpoch).toBe(1072)
	})

	it('gives an account with only vesting vaults a zero staking position', () => {
		const summary = summarizeLockupVaults(vaults.filter((vault) => vault.isVesting))
		expect(summary.totalStakedFlat).toBe(0n)
		expect(summary.vaultCount).toBe(0)
		expect(summary.weightedApyBps).toBe(0)
		expect(summary.nextMatureEpoch).toBeNull()
	})

	it('rolls up only the vesting vaults', () => {
		const vesting = summarizeVestingVaults(vaults)
		expect(vesting.vaultCount).toBe(2)
		expect(vesting.grantedFlat).toBe(AMOUNT_859 + AMOUNT_2874)
		expect(vesting.heldFlat).toBe(AMOUNT_859 + AMOUNT_2874)
		expect(vesting.held).toBeCloseTo(3_228_263.615158011, 6)
		expect(vesting.claimableFlat).toBe(0n)
		expect(vesting.claimable).toBe(0)
		expect(vesting.notStartedCount).toBe(2)
		expect(vesting.fullyVestedCount).toBe(0)
		expect(vesting.earliestStartEpoch).toBe(1665)
		expect(vesting.latestEndEpoch).toBe(4154)
	})
})

describe('validator stake from vesting grants', () => {
	const validator = Uint8Array.from({ length: 48 }, (_value, offset) => offset + 1)
	const validatorKey = toBase58(validator)

	it('counts what a grant backing a validator still holds, as the node does', () => {
		const vaults = parseLockupVaultEntries(
			[
				[enc('1'), encodeVault({ amount: 1_000_000_000_000n, validator })],
				[enc('2'), vestVault({ amount: 5_000n, claimed: 1_000n, validator })]
			],
			{ currentEpoch: 150 }
		)
		const summary = summarizeLockupVaults(vaults)
		expect(summary.stakeByValidator[validatorKey]).toBe(1_000_000_000_000n + 4_000n)
		expect(summary.totalStakedFlat).toBe(1_000_000_000_000n)
	})

	it('keeps the validator for an account that only holds a backing grant', () => {
		const vaults = parseLockupVaultEntries(
			[[enc('2'), vestVault({ amount: 5_000n, validator })]],
			{
				currentEpoch: 150
			}
		)
		const summary = summarizeLockupVaults(vaults)
		expect(summary.vaultCount).toBe(0)
		expect(summary.stakeByValidator).toEqual({ [validatorKey]: 5_000n })
	})
})

describe('reference epoch', () => {
	it('fails loudly on a non-finite epoch instead of dropping every grant', () => {
		const entries = [[enc('859'), VAULT_859]] as const
		expect(() => parseLockupVaultEntries(entries, { currentEpoch: Number.NaN })).toThrow(
			RangeError
		)
	})
})

describe('summarizeVestingVaults', () => {
	it('sums vested, claimed and claimable mid-schedule', () => {
		const vaults = parseLockupVaultEntries(
			[
				[enc('1'), vestVault({ amount: 1_000n, claimed: 100n })],
				[enc('2'), vestVault({ amount: 2_000n, mature_epoch: 50n, vest_end_epoch: 150n })],
				[enc('3'), vestVault({ amount: 400n, mature_epoch: 300n, vest_end_epoch: 300n })]
			],
			{ currentEpoch: 150 }
		)
		const vesting = summarizeVestingVaults(vaults)
		expect(vesting.vestedFlat).toBe(500n + 2_000n)
		expect(vesting.claimedFlat).toBe(100n)
		expect(vesting.claimed).toBe(0.0000001)
		expect(vesting.claimableFlat).toBe(400n + 2_000n)
		expect(vesting.heldFlat).toBe(900n + 2_000n + 400n)
		expect(vesting.lockedFlat).toBe(500n + 400n)
		expect(vesting.notStartedCount).toBe(1)
		expect(vesting.fullyVestedCount).toBe(1)
		expect(vesting.earliestStartEpoch).toBe(50)
		expect(vesting.latestEndEpoch).toBe(300)
	})

	it('counts a fully vested, partly claimed grant as fully vested', () => {
		const vesting = summarizeVestingVaults(
			parseLockupVaultEntries([[enc('1'), vestVault({ amount: 1_000n, claimed: 400n })]], {
				currentEpoch: 250
			})
		)
		expect(vesting.fullyVestedCount).toBe(1)
		expect(vesting.claimableFlat).toBe(600n)
		expect(vesting.lockedFlat).toBe(0n)
	})

	it('counts a gradual grant as started from its first epoch', () => {
		const vesting = summarizeVestingVaults(
			parseLockupVaultEntries([[enc('1'), vestVault({ amount: 1_000n })]], {
				currentEpoch: 100
			})
		)
		expect(vesting.vestedFlat).toBe(0n)
		expect(vesting.notStartedCount).toBe(0)
	})

	it('splits a real grant into locked and claimable without counting either twice', () => {
		const vesting = summarizeVestingVaults(
			parseLockupVaultEntries([[enc('859'), VAULT_859]], { currentEpoch: 2000 })
		)
		const vestedFlat = (AMOUNT_859 * BigInt(2000 - 1665)) / BigInt(4154 - 1665)
		expect(vesting.claimableFlat).toBe(vestedFlat)
		expect(vesting.lockedFlat).toBe(AMOUNT_859 - vestedFlat)
		expect(vesting.lockedFlat + vesting.claimableFlat).toBe(vesting.heldFlat)
	})

	it('returns a zeroed summary when there are no vesting vaults', () => {
		const vesting = summarizeVestingVaults(
			parseLockupVaultEntries([[enc('1'), encodeVault()]], { currentEpoch: 941 })
		)
		expect(vesting.vaultCount).toBe(0)
		expect(vesting.heldFlat).toBe(0n)
		expect(vesting.held).toBe(0)
		expect(vesting.earliestStartEpoch).toBeNull()
		expect(vesting.latestEndEpoch).toBeNull()
	})
})

describe('sdk.staking.getPosition with vesting grants', () => {
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	it('splits one owner read into staking and vesting', async () => {
		const page = encode(
			new Map<SerializableValue, SerializableValue>([
				[
					enc('rows'),
					new Map<SerializableValue, SerializableValue>([
						[enc('7'), encodeVault()],
						[enc('859'), VAULT_859]
					])
				],
				[enc('cursor'), null]
			])
		)
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			headers: new Headers({ 'content-type': 'application/octet-stream' }),
			arrayBuffer: async () =>
				page.buffer.slice(page.byteOffset, page.byteOffset + page.byteLength)
		})
		vi.stubGlobal('fetch', fetchMock)

		const position = await new AmadeusSDK().staking.getPosition(
			'6CGfDu5EyJqgdgMtqG1ixurY5KerzqxRBFe8bWQsbnS9torCVZrRPgSudy4VQTRhEW',
			{ currentEpoch: 941 }
		)

		expect(fetchMock).toHaveBeenCalledTimes(1)
		expect(position.vaults.map((vault) => vault.index)).toEqual([7])
		expect(position.vaultCount).toBe(1)
		expect(position.totalStakedFlat).toBe(1_000_000_000_000n)
		expect(position.vestingVaults.map((vault) => vault.index)).toEqual([859])
		expect(position.vesting.heldFlat).toBe(AMOUNT_859)
		expect(position.vesting.earliestStartEpoch).toBe(1665)
	})
})
