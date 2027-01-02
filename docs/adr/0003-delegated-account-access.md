# Delegate tracking independently of sign-in

Fareloch's existing HTTP API will support every signed-in tracking workflow, including calculations and exports, with OpenAPI and a Markdown guide for agents. A separate MCP server can wait until a client needs one. Guest data, appearance and camera control belong to the device, so agents supply decoded barcode numbers.

An owner can issue and revoke named API tokens individually. Signing out ends login sessions while an unattended agent can keep working. Changing the password or completing recovery revokes all API tokens so the owner can regain exclusive access.

An API token grants no authority over login sessions, passwords, email verification or API token management. This keeps an agent from extending its own access or locking the owner out.

The owner confirms their password at creation and sees the secret once. Read-only access includes profile and exports. Read/write access adds tracking changes and deletions. Tokens expire after 30, 90 or 365 days, with read-only and 90 days as the defaults.

Two identical meals can be intentional. A caller can distinguish a retry from another entry by supplying a per-token idempotency key. Fareloch retains a successful write's result for 24 hours and rejects a different request using that key during the same window.
