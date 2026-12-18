CREATE TABLE users (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username TEXT NOT NULL UNIQUE
        CHECK (username ~ '^[a-z0-9_-]{3,30}$'),
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE links (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,
    slug TEXT NOT NULL
        CHECK (slug ~ '^[a-z0-9-]{1,30}$'),
    url TEXT NOT NULL,
    title TEXT,
    is_public BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, slug)
);

CREATE TABLE click_events (
    event_id UUID PRIMARY KEY,
    link_id BIGINT NOT NULL
        REFERENCES links(id) ON DELETE CASCADE,
    clicked_at TIMESTAMPTZ NOT NULL,
    referrer TEXT,
    is_bot BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX ON click_events (link_id, clicked_at);

CREATE TABLE daily_link_stats (
    link_id BIGINT NOT NULL
        REFERENCES links(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    clicks INT NOT NULL DEFAULT 0,
    PRIMARY KEY (link_id, day)
);
