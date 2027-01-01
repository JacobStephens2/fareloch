# Keep paid photo analysis outside delegated tracking access

[Delegated access](0003-delegated-account-access.md) lets agents calculate nutrition and log meals. Photo analysis spends the host's money, so only a signed-in person with a verified email can request it. Neither API token scope grants permission to run an analysis or use the administrator dashboard.

The administrator needs to see costs even when no food is logged. Track usage per analysis, including the administrator's own requests, independently of meal entries. Exempt the administrator's account from individual usage emails only.

The administration site uses the existing account credentials with a separate session on its own host. This keeps administrative access out of the consumer app's login and offline cache.

Simultaneous requests could each appear affordable against the same remaining budget. Reserve the maximum estimated cost before dispatch under a database write lock. Retain unresolved reservations when the provider does not report usage, accepting that less money may be available until the next UTC month.
