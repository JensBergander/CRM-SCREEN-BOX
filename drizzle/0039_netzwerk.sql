CREATE TABLE `network_members` (
	`company_id` int NOT NULL,
	`status_token` varchar(64) NOT NULL,
	`unseen` boolean NOT NULL DEFAULT false,
	`changes` text,
	`refresh_on` date,
	`confirmed_at` timestamp,
	`check_sent_at` timestamp,
	`archived_at` timestamp,
	`deletion_requested_at` timestamp,
	CONSTRAINT `network_members_company_id` PRIMARY KEY(`company_id`),
	CONSTRAINT `network_members_status_token_unique` UNIQUE(`status_token`)
);
--> statement-breakpoint
CREATE TABLE `network_profiles` (
	`id` int AUTO_INCREMENT NOT NULL,
	`company_id` int,
	`request_id` int,
	`data` text NOT NULL,
	`consent_at` timestamp,
	`consent_text` text,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `network_profiles_id` PRIMARY KEY(`id`),
	CONSTRAINT `network_profiles_request_id_unique` UNIQUE(`request_id`)
);
--> statement-breakpoint
CREATE TABLE `network_requests` (
	`id` int AUTO_INCREMENT NOT NULL,
	`company_id` int,
	`token` varchar(64) NOT NULL,
	`expires_on` date NOT NULL,
	`sent_at` timestamp,
	`reminded_at` timestamp,
	`submitted_at` timestamp,
	`blocked_at` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `network_requests_id` PRIMARY KEY(`id`),
	CONSTRAINT `network_requests_token_unique` UNIQUE(`token`)
);
--> statement-breakpoint
ALTER TABLE `network_members` ADD CONSTRAINT `network_members_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_profiles` ADD CONSTRAINT `network_profiles_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_profiles` ADD CONSTRAINT `network_profiles_request_id_network_requests_id_fk` FOREIGN KEY (`request_id`) REFERENCES `network_requests`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_requests` ADD CONSTRAINT `network_requests_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `network_profiles_company_idx` ON `network_profiles` (`company_id`);--> statement-breakpoint
CREATE INDEX `network_requests_company_idx` ON `network_requests` (`company_id`);