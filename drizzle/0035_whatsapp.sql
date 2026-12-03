CREATE TABLE `whatsapp_messages` (
	`id` int AUTO_INCREMENT NOT NULL,
	`body` text NOT NULL,
	`sender` varchar(255),
	`received_at` timestamp NOT NULL DEFAULT (now()),
	`status` enum('neu','zugeordnet','ignoriert') NOT NULL DEFAULT 'neu',
	`company_id` int,
	`activity_id` int,
	CONSTRAINT `whatsapp_messages_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `activities` MODIFY COLUMN `type` enum('notiz','anruf','phase','mail','termin','whatsapp') NOT NULL;--> statement-breakpoint
ALTER TABLE `whatsapp_messages` ADD CONSTRAINT `whatsapp_messages_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `whatsapp_messages` ADD CONSTRAINT `whatsapp_messages_activity_id_activities_id_fk` FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `whatsapp_status_idx` ON `whatsapp_messages` (`status`,`received_at`);