# MIRA → VektorRx: manual roster & pricing handoff

Give this to **Cursor Mira**. VektorRx owns these tables on **VektorRx Supabase**. MIRA **inserts into staging only**. The Vortex agent processes batches, writes exceptions, then **moves** the batch to post-staging archive (MIRA does not write archive).

---

## What MIRA does vs what VektorRx does

| Who | Responsibility |
|-----|----------------|
| **MIRA** | Digitize manual files → insert one **batch** + **lines** into **staging** |
| **VektorRx agent** | Poll staging → check SAP/Vistex → exceptions + unloaded + stats → **move** to archive with `action_taken` |

Do **not** ask VektorRx to poll MIRA-owned tables. Do **not** insert into `mira_processed_*`.

---

## Tables (three shapes — not one wide table)

Use **separate tables**. Do not mix roster members and price lines in one line table.

> **Note:** This is **in addition to** EDI 845. VektorRx still processes EDI as today. MIRA manuals use the staging → archive path below.

### 1. Batch header (always) — `mira_staging_batches`

One row per file / contract shipment.

| Column | Type | Required | Notes |
|--------|------|----------|--------|
| `id` | uuid | yes | Generate UUID; use as `batch_id` on lines |
| `kind` | text | yes | `'ROSTER'` or `'PRICING'` only |
| `contract_number` | text | yes | Vistex / vendor **control number** (same id EDI uses as vendor contract) |
| `manufacturer` | text | yes | Trading partner / MFG short name |
| `gpo` | text | no | Buying group if known |
| `contract_effective` | date | no | Header / group effective `YYYY-MM-DD` |
| `contract_expiration` | date | no | Header / group expiration `YYYY-MM-DD` |
| `source_filename` | text | yes | Original file name |
| `source_message_id` | text | no | Mail / MIRA job id for audit |
| `received_at` | timestamptz | yes | When you landed the batch (usually `now()`) |
| `status` | text | yes | Always insert as `'pending'` |
| `line_count` | int | yes | Number of line rows you insert |
| `created_by` | text | yes | `'mira'` |

**One contract per batch.** If a file has two contracts, split into two batches.

`kind` picks which line table you fill:

- `kind = 'ROSTER'` → only `mira_staging_roster_lines`
- `kind = 'PRICING'` → only `mira_staging_pricing_lines`

---

### 2. Roster lines — `mira_staging_roster_lines`

One row per rostered **member** (customer). Used when `kind = 'ROSTER'`.

| Column | Type | Required | Notes |
|--------|------|----------|--------|
| `batch_id` | uuid | yes | FK → `mira_staging_batches.id` |
| `line_no` | int | yes | 1-based stable index within the file (unique per batch) |
| `contract_number` | text | yes | Same as batch (denormalized OK) |
| `party_code` | text | yes | HIN or DEA value as on the file (can be blank `''` if only `id_340b` is known) |
| `party_code_type` | text | yes | `'21'` / `'HIN'`, `'11'` / `'DEA'`, or `'PI'` if the value is a 340B ID in `party_code`. Often blank/unknown on manuals — Vektor still matches |
| `id_340b` | text | no | Optional 340B ID (e.g. `DSH…`). Preferred match key → SAP `dim_Customer.[340Bid]`, then HIN, then DEA |
| `party_name` | text | yes | Customer / ship-to name |
| `party_address1` | text | no | Street (helps fuzzy match if number wrong) |
| `party_address2` | text | no | |
| `party_city` | text | no | |
| `party_state` | text | no | |
| `party_zip` | text | no | |
| `member_effective` | date | yes | Member start on this contract `YYYY-MM-DD` |
| `member_expiration` | date | yes | Member end `YYYY-MM-DD` |
| `trade_org` | text | no | Leave null/blank. VektorRx sets Trade Org from SAP/Vistex (`7xxxxx`) when the customer matches — do not send class-of-trade text |
| `notes` | text | no | Free text |

**VektorRx will check:** customer in SAP master (`id_340b` → `[340Bid]`, then HIN, then DEA), on Vistex contract, member dates vs Vistex, contract loaded.

If identifiers are missing or wrong but **name and/or address** hit SAP, the exception still opens as unmatched and gets Query Center–style pills: **Manual**, **≠ license**, **name match** / **addr match** (informational — analyst does not pick a SAP account yet).

---

### 3. Pricing lines — `mira_staging_pricing_lines`

One row per **NDC / price** line. Used when `kind = 'PRICING'`.

| Column | Type | Required | Notes |
|--------|------|----------|--------|
| `batch_id` | uuid | yes | FK → `mira_staging_batches.id` |
| `line_no` | int | yes | 1-based stable index (unique per batch) |
| `contract_number` | text | yes | Same as batch |
| `ndc` | text | yes | 11-digit or dashed (`70121-2716-02` OK); we normalize |
| `item_description` | text | no | Product name / desc |
| `uom` | text | yes | e.g. `UN`, `EA` |
| `unit_price` | numeric | yes | Contract unit price from the file |
| `price_effective` | date | yes | Price / product valid from `YYYY-MM-DD` |
| `price_expiration` | date | yes | Price / product valid to `YYYY-MM-DD` |
| `sap_product_number` | text | no | If OCR’d; we still verify in SAP |
| `notes` | text | no | |

**VektorRx will check:** NDC in product master / EOL, on Vistex contract, price vs Vistex, product dates vs Vistex, contract loaded, discontinued-still-loaded.

---

## Contract loaded (no extra MIRA table)

You only send `contract_number` (+ optional header dates).  
VektorRx checks whether that control # is **loaded in Vistex**. If not:

- Shows on **Contracts Not Loaded** (`source = MIRA`)
- Raises `CONTRACT_NOT_LOADED` in the workbench  

When the same control # later appears in Vistex, VektorRx **drops it from Contracts Not Loaded** automatically (same AUTO_LOADED close-out as EDI — Stage not required). You do **not** send a separate “contracts” staging table.

---

## Insert order & rules

1. Insert `mira_staging_batches` with `status = 'pending'`.
2. Insert all lines for that `batch_id` (roster **or** pricing, matching `kind`).
3. Set `line_count` equal to the number of lines inserted.
4. Dates always `YYYY-MM-DD` (or timestamptz only on `received_at`).
5. Idempotent key: `(batch_id, line_no)`. Prefer new `batch_id` per file version; do not reuse a processed id.
6. **Never** write to `mira_processed_batches` / `mira_processed_roster_lines` / `mira_processed_pricing_lines` — agent archives after processing.

---

## After processing (read-only for MIRA)

Agent moves the batch to archive and removes it from staging:

- `mira_processed_batches` (+ `mira_processed_roster_lines` / `mira_processed_pricing_lines`)
- Fields include `processed_at`, `contract_loaded`, `action_taken`, `exception_count`, `exception_codes`

Live triage: VektorRx **exception workbench** (`source_agent = mira`). KPI totals treat MIRA as **manual**. EDI 845 continues unchanged.

**Ops:** run Supabase migration `0033_mira_manual_staging.sql` before MIRA inserts.

---

## Minimal examples

### Roster batch

```json
{
  "id": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  "kind": "ROSTER",
  "contract_number": "APXBIO340B",
  "manufacturer": "AMNEAL BIOPHARMA",
  "gpo": "APEXUS, LLC",
  "contract_effective": "2026-01-01",
  "contract_expiration": "2026-12-31",
  "source_filename": "Amneal_Apexus_Roster_2026-03.xlsx",
  "received_at": "2026-03-07T18:00:00Z",
  "status": "pending",
  "line_count": 2,
  "created_by": "mira",
  "lines": [
    {
      "line_no": 1,
      "party_code": "ABCDEFGHI",
      "party_code_type": "21",
      "id_340b": "DSH110078B5",
      "party_name": "EXAMPLE CLINIC",
      "party_address1": "100 MAIN ST",
      "party_city": "DALLAS",
      "party_state": "TX",
      "party_zip": "75201",
      "member_effective": "2026-01-01",
      "member_expiration": "2026-12-31"
    }
  ]
}
```

### Pricing batch

```json
{
  "id": "ffffffff-1111-2222-3333-444444444444",
  "kind": "PRICING",
  "contract_number": "APXBIO340B",
  "manufacturer": "AMNEAL BIOPHARMA",
  "gpo": "APEXUS, LLC",
  "source_filename": "Amneal_Apexus_Prices_2026-03.xlsx",
  "received_at": "2026-03-07T18:05:00Z",
  "status": "pending",
  "line_count": 1,
  "created_by": "mira",
  "lines": [
    {
      "line_no": 1,
      "ndc": "70121-2716-02",
      "item_description": "METHYLENE BLUE 5 MG/ML",
      "uom": "UN",
      "unit_price": 124.00,
      "price_effective": "2026-01-01",
      "price_expiration": "2026-12-31"
    }
  ]
}
```

(JSON above is the logical payload; physical write = batch row + line rows in Supabase.)

---

## Checklist for Mira Cursor

- [ ] Connect with VektorRx Supabase service role (write staging only).  
- [ ] Create uuid + insert batch `status=pending`.  
- [ ] Insert lines into the correct table for `kind`.  
- [ ] Roster: HIN/DEA type + member dates required.  
- [ ] Pricing: NDC + price + UOM + price dates required.  
- [ ] One contract per batch; correct `line_count`.  
- [ ] No writes to processed/archive tables.  
- [ ] No expectation that “loaded?” is computed by MIRA — VektorRx does that.
