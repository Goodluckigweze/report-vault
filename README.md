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

Public demo tradeoff: anyone with a document id link can download that demo document. A private vault needs sign in before download. History list never includes document text.
