# rd-blog at one commit, with its dependencies installed and Claude Code on the PATH.
FROM composer:2 AS composer
FROM node:22-bookworm-slim AS node

FROM php:8.4-cli-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends git unzip ripgrep libpq-dev libzip-dev libicu-dev libpng-dev libjpeg-dev libwebp-dev \
 && docker-php-ext-configure gd --with-jpeg --with-webp \
 && docker-php-ext-install -j"$(nproc)" pdo_pgsql pgsql zip intl gd bcmath pcntl \
 && rm -rf /var/lib/apt/lists/*
COPY --from=composer /usr/bin/composer /usr/local/bin/composer
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && echo 'memory_limit=1G' > /usr/local/etc/php/conf.d/memory.ini
ARG CLAUDE_CODE_VERSION
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && claude --version

RUN useradd --create-home --uid 1000 agent && mkdir /work && chown agent:agent /work
USER agent
WORKDIR /work
# Dependencies first, so tasks with the same lock files share these layers.
COPY --chown=agent:agent composer.json composer.lock package.json package-lock.json ./
RUN composer install --no-interaction --prefer-dist --no-scripts --no-autoloader && npm ci --no-audit --no-fund
COPY --chown=agent:agent . .
RUN cp .env.example .env \
 && composer dump-autoload --optimize \
 && php artisan key:generate \
 && npm run build
