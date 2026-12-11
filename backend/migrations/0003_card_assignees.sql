-- Responsável (opcional) por cada cartão. A API garante que seja membro do projeto.
ALTER TABLE cards ADD COLUMN assignee_id text;

CREATE INDEX cards_assignee_id_idx ON cards(assignee_id) WHERE assignee_id IS NOT NULL;
