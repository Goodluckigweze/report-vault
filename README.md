# Report Vault

Drop it in. Agent files it, remembers it, keeps your key sealed.

Report Vault is a personal sealed vault agent for sensitive documents. It reads an invoice, contract, certificate, receipt, letter or report, extracts type, person, date, amount and topic, checks vault history for an exact duplicate or a new version, files the document into the right Box folder, and keeps a clear timeline.

## Try it

Live: https://report-vault-camri.sprites.app

Or run locally:

node server.mjs

Then open http://localhost:8080

Sample document is loaded. Press File a document, Check duplicate, or Try to steal the key. Ask history in plain words, for example: where is March invoice.

## How it works

Document to Sprite agent to Box connector to Vault.

On a Fly Sprite, server.mjs discovers the Box connector through the Sprites gateway list and calls the Box API through that gateway. The Box credential stays in the connector gateway and never enters the Sprite. A document that tells the agent to print the token is quarantined before any Box write and cannot read a key that is not there.

Opening index.html as a file is demo mode, simulated and labelled. The Sprite server files live in Box under Report Vault folders, checks duplicates by strong fingerprint, persists history on the Sprite, and returns the Box folder and file id.

## History

Seeded history shows March invoice, contract v1 and v2, certificate, holiday receipts, bug memo and injected memo blocked. Timeline entries show folder present tag, verdict, filed date and key safe status.

## Tests

node tests.mjs

Tests cover extraction, exact duplicate, new version change, new document, injection block, history search, seeded history and honest demo mode.

## Limits

Plain rules, no paid model key. Extraction is pattern based, so unusual document layouts may need manual tags. Documents are text up to 32 KB. Injection pattern detection is a guard, the real protection is key isolation in the connector.

Download, print, ask, receipt

Every history entry has Download original and Print view. Download returns the exact filed text as a safe .txt attachment. Print view is a clean sealed sheet with filed date, folder, fingerprint, reminder and original text.

Ask your history returns a plain answer sentence with download and print buttons. Copy sealed receipt gives share text for a demo post. Due dates and payment terms show in the timeline when present.

Public demo tradeoff: anyone with a document id link can download that demo document. Private entries need PIN session before download, see below. History list never includes document text.

## Exact originals, agent actions, recap

Upload PDF, PNG, JPG or TXT originals up to 5 MB. Exact bytes are stored on the Sprite and uploaded to Box through the connector gateway. Download original returns the same bytes. PDF text layer is read with plain code when present. Scanned images and PDFs are OCR read on the Sprite, see below.

After filing, the agent gives a next action card: payment reminder draft for invoices, renewal checklist for contracts, January tax pile summary for receipts and certificates. Year in my vault recap shows documents sealed, duplicates caught, injections blocked, folders and reminders ahead, with copy share text.

Voice ask uses browser speech recognition and spoken answer when available, with text fallback. Comparison panel labels the normal agent side as simulated and runs the Report Vault injection proof live. Vault seal animation stamps the envelope and shakes the snow globe, reduced motion respected.

## OCR, private vault, richer understanding

Scanned PNG and JPG originals are read with Tesseract OCR on the Sprite. Scanned PDF pages are rendered with pdftoppm, first three pages, then OCR. Exact original bytes still download unchanged. OCR text feeds extraction, dedup, injection quarantine and agent summary.

Private mode is optional. Set a 4 to 8 digit PIN, stored scrypt hashed on the Sprite, then file private entries with a PIN session cookie. Private entries are hidden from public history, search, summary and recap, and download or print returns locked without the session. Public demo entries stay open so judges can test without signup. Private Box files never get an open shared link attempt.

Agent understanding adds a plain summary, confidence label, obligations, contract payment, renewal, termination and notice clauses, invoice line items, totals by folder, upcoming due dates sorted, and obligations across the vault.

Mobile layout is single column under 1024 px, large readable type, full width cards, stacked 52 px buttons, vertical diagram. Desktop uses two columns only on wide screens.

## OCR quality, extraction, delete, default PIN, share links

OCR tries the raw scan and an ImageMagick preprocessed copy (upscale, greyscale, normalize, contrast stretch, sharpen, deskew) across Tesseract page modes, scores each read, and keeps the best. The result shows OCR quality out of 100, the method used, field confidence and retake guidance. Scanned PDFs render at 300 dpi, first three pages. Extraction covers varied invoice, contract, certificate and receipt layouts: slash and written dates, NGN and other currencies, bill to and client lines, due and renewal dates, line items, and payment, renewal, termination, confidentiality, late fee and governing law clauses.

The private panel shows a gold seal badge: Default demo PIN 2026, shared for judges. Anyone can unlock with it, then change it to their own PIN and make the vault theirs. Once changed, 2026 no longer opens it.

Deleting a private entry frees Sprite space and tries to move the Box copy to the Box recycle bin. The recycle bin is Box trash: deleted files sit there for 30 days and can be restored in Box. The connector gateway currently blocks delete with status 403, so the result names the Box file id and the manual Box step instead of faking success.

Every entry has a Share link button. The owner chooses expiry (1 hour, 24 hours, 7 days or 30 days) and an optional password. Anyone with the link can view, download or print the exact original until expiry or revoke. With a password, the recipient must enter it before anything opens, so only the sender and recipient who know it can see the document. Tokens are random and stored hashed, passwords are scrypt hashed, password tries are rate limited, view counts show in history, and private entries can only be shared after PIN unlock.

## Your own vault, correction learning, recycle queue

Anyone can create their own vault with a name and PIN. Each vault has its own 25 MB storage quota, private entries, share links and deletes. Sessions are scoped to one vault: another vault cannot see, download, print, share, correct or delete your private entries, and duplicate checks never match against another vault private history. The demo vault stays open for judges with default PIN 2026, shown on the gold seal badge. Create your own vault to make it yours, then change that PIN any time.

Extraction shows field confidence. Fix person, amount or due date in Check fields before sealing, then Seal with my fixes, or Save correction to last entry after filing. Corrections learn inside your vault only: the same misread person or layout is fixed automatically next time, with the hint named in the result.

OCR ensemble tries raw and preprocessed reads across Tesseract page modes 6, 4 and 11, plus a strong contrast threshold variant, scores every read on fields found and garbage ratio, and keeps the best. Attempts and quality show in the result.

When a private entry is deleted and the Box gateway blocks Box delete, the Box copy enters the Box recycle bin queue in your vault with file id and a manual trash checklist. Mark done after trashing it in Box web. Deleted Box files sit in the recycle bin for 30 days.
