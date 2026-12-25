---
name: flashcards
description: Make flashcards from a book in the user's Carrel library and add them to the book's deck. Use when the user asks for flashcards, study cards or spaced-repetition cards from a book or chapter, wants to remember something they read, or wants existing cards improved.
---

# Flashcards from a book

Write few, small, clear cards, each linked to the passage it comes from. Carrel schedules the reviews.

## Steps

1. **Find the book and the chapters.** Use `library_overview` when the user says "what I'm reading", otherwise `search_library`. Then `read_text` without a chapter for the numbered chapters and the reader's place. The numbers count front matter too, so "chapter 3" means the chapter *named* that, whatever its number.
2. **Choose what to cover.** Do what the user asked for. If they named no chapter, use the last chapter they finished. Don't make cards from chapters they haven't reached unless they ask. If they do, say once that it goes past their place. Ask a question only when you can't tell which book they mean.
3. **Read** every page of the chapter with `read_text`. Make cards from the text, not from memory of the book.
4. **Check the existing cards** with `get_study_material` and the `book_id`, so new cards don't repeat old ones.
5. **Draft.** Default to 5 to 10 cards for a chapter, or the number asked for. First read the rules and examples in [references/twenty-rules.md](references/twenty-rules.md).
6. **Check every card** against the list below, as a separate step. If you can use a smaller model or a subagent, give it the cards, the passages and the checklist. Rewrite or drop cards that fail. Fewer good cards are better than the full number.
7. **Add them** with `add_cards` in one call. Give each card its `chapter` and `paragraph`: the number in `[brackets]` where `read_text` shows the answer.
8. **Tell the user** how many were added and how many are due today, with the deck link from the answer. Show the cards if there are ten or fewer. Don't ask for approval first: cards are easy to change or delete in the app.

## Checklist for each card

- One fact, one answer. If the answer has "and" or a list in it, split it.
- The answer is short: a few words, one sentence at most.
- Only one answer is right, and the question is clear to someone who read the book last month.
- It makes sense on its own, among cards from other books. Name the book, person or theory in the question ("In Persuasion, who…").
- It is plain text: Markdown, such as asterisks, would show on the card.
- The question doesn't give the answer away, and isn't answered yes or no.
- The answer is in the text you read, at the paragraph you cite.
- It's worth remembering. Skip trivia such as page details, unless asked.

## What to make cards about

- **Non-fiction:** the main claim and the reason for it, definitions, causes, numbers that matter (rounded), how two similar ideas differ, a good example of each idea.
- **Fiction:** who people are to each other, what someone wants, the turning points and why they happened, a line worth knowing by heart. Not a quiz about the plot.
- **Languages and technical books:** one term, rule or step each, with a short example sentence.

## Improving existing cards

When the user says a card is confusing or hard to remember, read it with `get_study_material` and reword it with `update_card`. The schedule is kept. If the card has more than one fact, split it: add new cards. Suspend a card with `update_card` when it isn't worth keeping.

If the write tools are missing, the connection is Read only. Show the cards in your answer. Say that adding them needs Full access: the user must disconnect in Carrel (Settings → Connections) and connect again.
