---
name: flashcards
description: Make flashcards from a book in the user's Carrel library and add them to the book's deck. Use when the user asks for flashcards, study cards or spaced-repetition cards from a book or chapter, wants to remember something they read, wants existing cards improved, or wants to be quizzed on their cards.
---

# Flashcards from a book

Write cards the user will still be glad to see in a year: few, small, clear, and tied to the passage they come from. Carrel schedules the reviews; your work is the wording.

## Steps

1. **Find the book and the chapters.** Use `library_overview` when the user says "what I'm reading", otherwise `search_library` or `list_books`. Then `get_contents` for the numbered chapters and the reader's place. The numbers count front matter too, so "chapter 3" means the chapter *named* that, whatever its number.
2. **Settle what to cover.** Use what the user asked for. If they named no chapter, take the last chapter they finished. Don't make cards from chapters they haven't reached unless they ask; if they do, say once that it goes past their place. Ask a question only when you can't tell which book they mean.
3. **Read the text** with `read_text`, every page of the chapter, not only the first. Make cards from what the text says, not from what you remember about the book.
4. **Check what's there** with `get_deck`, so new cards don't repeat old ones.
5. **Draft.** Default to 5 to 10 cards for a chapter, or the number asked for. Read [references/twenty-rules.md](references/twenty-rules.md) before drafting; it has the rules with examples from books.
6. **Check every card** against the list below, as a separate pass. If you can hand work to a smaller model or a subagent, give it the cards, the passages and the checklist. Rewrite or drop what fails. Fewer good cards beat a full quota.
7. **Add them** with `add_cards` in one call. Give each card its `chapter` and `paragraph`: the number in `[brackets]` where `read_text` shows the answer.
8. **Tell the user** how many were added and how many are due today, with the deck link from the answer. Show the cards themselves if there are ten or fewer. Don't ask for approval first; cards are easy to change or remove in the app.

## Checklist for each card

- One fact, one answer. If the answer has "and" or a list in it, split it.
- The answer is short: a few words, one sentence at most.
- Only one answer is right. Someone who read the book last month would know what is being asked.
- It makes sense on its own, weeks later, among cards from other books. Name the book, person or theory in the question ("In Persuasion, who…").
- It is plain text: Markdown marks such as asterisks would show on the card.
- The question doesn't give the answer away, and isn't answered yes or no.
- The answer is in the text you read, at the paragraph you cite.
- It's worth remembering. Skip trivia such as page details, unless asked.

## What to make cards about

- **Non-fiction:** the main claim and the reason for it, definitions, causes, numbers that matter (rounded), how two similar ideas differ, a good example of each idea.
- **Fiction:** who people are to each other, what someone wants, the turning points and why they happened, a line worth knowing by heart. Not a quiz about the plot.
- **Languages and technical books:** one term, rule or step each, with a short example sentence.

## Improving existing cards

When the user says a card is confusing or keeps failing, read it with `get_deck`, reword it with `update_card` (the schedule is kept), and split it by adding new cards if it holds more than one fact. Suspend a card with `update_card` when it isn't worth keeping. Delete cards with `delete_cards` only when the user asks for that: it can't be undone.

## Reviewing with the user

When the user wants to be quizzed, get a card with `review_next` and ask only its question. After they answer, show the card's answer, say briefly what was right or missing, and suggest a grade: again (they didn't know it), hard, good or easy. Record the grade they choose with `grade_card`, which answers with the next card. Never grade a card they haven't answered. If a grade was wrong, `undo_last_review` takes it back. Stop when they want to stop.

If the write tools are missing, the connection can only read. Show the cards in your answer and say that adding them needs a “Full access” connection: disconnect in Carrel (Settings, Connections) and connect again.
