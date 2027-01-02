# Fareloch

Fareloch lets people track food, nutrition targets and body measurements. This glossary covers tracking and the access an account owner can delegate to an agent.

## Language

**Account owner** is the person whose signed-in Fareloch account holds the meal log, recipes, measurements and targets.

**API token** is a named, independently revocable credential an **Account owner** gives an agent to access that owner's tracking data. The owner retains control of sign-in, account security and API tokens.
_Avoid_ login token, password reset token

**Phase preset** is a pair of rest-day and workout-day nutrition targets calculated from the account's saved weight for Lean Gain, Maintenance or Mini-Cut.

**Meal entry** is one logged food, recipe or set of calories and macronutrients for a specific date and **Meal**.
_Avoid_ meal when referring to a single entry

**Meal** is the group of **Meal entries** for breakfast, lunch, dinner or snacks on one day.

**Photo analysis** is the assessment of a food photo and any optional context the person supplies. It can incur a cost even if the person never logs the food.

**Photo estimate** is a draft of the foods, portions, calories, protein, carbs and fat inferred by **Photo analysis**. Confirming it adds a separate **Meal entry** for each distinct food or mixed dish in the reviewed draft.

**Analysis cost** is the estimated amount the host pays for one **Photo analysis**, regardless of how many **Meal entries** result.

**Monthly analysis budget** is the spending limit shared by all accounts for **Photo analysis** in a calendar month.

**Administrator** is the person who monitors **Photo analysis** usage and costs across accounts and controls access and spending limits.
