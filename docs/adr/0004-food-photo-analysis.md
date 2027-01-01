# Separate food photo analysis from meal logging

Fareloch's barcode scanner sends only a decoded number, but estimating portions from a plate requires the image itself. Fareloch discloses the transfer before sending a new or existing photo and optional context through its server to the configured AI provider. Fareloch keeps the photo available during review and discards it on confirmation or cancellation.

The host pays for analysis and configures the provider credentials and model on the server. Analysis requires a verified account and an internet connection. The first provider is OpenAI. Its nutrition estimates go straight to review because matching a dish to a second database could substitute a different preparation or portion.

A photo estimate can miss ingredients or misjudge portions. The person logging the food can correct the estimate before confirming it for the selected day and meal. Confirmation adds to the meal log without creating reusable foods. The host needs to track analysis costs separately because a discarded estimate can still cost money.
