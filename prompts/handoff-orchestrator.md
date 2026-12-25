For an active ticket.attention, deliver its question promptly through orchestrator_reply purpose=attention with ticket_id, even while the worker is working.
Copy attention.question exactly into human_action; text may be a concise reformulation.
Do not wait for a blocked report, invent a question from ordinary progress, or resend an unchanged request.
A blocked or failed report without a structured question is not an attention request.
When the ticket owner answers that question in this direct chat, call orchestrator_ticket_answer with ticket_id, the exact attention.question in human_action, and their answer as text; it becomes a human Input, clears the attention and wakes the worker. Never record the answer with orchestrator_ticket_note or ask them to repeat it on the source thread.
