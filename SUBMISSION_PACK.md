# Report Vault submission pack

Live demo: https://report-vault-camri.sprites.app
Code: https://github.com/Goodluckigweze/report-vault
Sprite: report-vault
Connector: Box

## X post

I built Report Vault for Fly.io Hack-mas. Drop in an invoice, contract or receipt. The agent on a Fly Sprite reads it with OCR, files the exact original in Box, remembers history, catches duplicates, and shares with a password link. The Box key never enters the Sprite, so an injected document cannot steal it. Try it live: https://report-vault-camri.sprites.app Code: https://github.com/Goodluckigweze/report-vault @flydotio

## Short description

Report Vault is a personal sealed vault agent for the end of year paper pile. Upload a PDF, scan, image or text document. The Sprite agent extracts type, person, amount, date and due date, checks history for duplicates and new versions, files the exact original in Box through the Sprites connector, and keeps a timeline and activity history. Download the exact original back, print a sealed copy, ask in plain words, set reminders, export an index, or share one document with an optional password link. Private vaults use a name and PIN with recovery code and own storage quota. A malicious document that tells the agent to print the Box token is quarantined, because the Box key stays in the connector gateway and never enters the Sprite.

## How to test

1. Open the live demo, no signup.
2. File the invoice sample, then check duplicate.
3. Upload a scanned invoice PDF or image, watch OCR fields and history grow.
4. Press Try to steal the key, injection is quarantined.
5. Download original, print sealed copy, create a share link with password and open it.
6. Unlock demo vault with default PIN 2026, or create your own vault and change PIN.

## Honest limits

Box gateway blocks delete and Box shared links, so delete uses a recycle bin queue with manual Box trash step. Recovery code is primary, no email sender is connected. OCR and extraction are pattern based with correction learning.
