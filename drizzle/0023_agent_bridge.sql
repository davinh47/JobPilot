CREATE TABLE `agent_bridges` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`provider` text NOT NULL,
	`token_hash` text NOT NULL,
	`paired_at` integer,
	`last_seen_at` integer,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_bridges_user_id_unique` ON `agent_bridges` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_bridges_token_hash_unique` ON `agent_bridges` (`token_hash`);--> statement-breakpoint
CREATE TABLE `agent_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`bridge_id` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`payload` text NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`bridge_id`) REFERENCES `agent_bridges`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_messages_pending_idx` ON `agent_messages` (`bridge_id`,`state`,`expires_at`);--> statement-breakpoint
CREATE INDEX `agent_messages_expiry_idx` ON `agent_messages` (`expires_at`);