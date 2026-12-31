use zed::settings::LspSettings;
use zed_extension_api as zed;

struct LaminarExtension;

impl zed::Extension for LaminarExtension {
    fn new() -> Self {
        Self
    }

    fn language_server_command(
        &mut self,
        server_id: &zed::LanguageServerId,
        worktree: &zed::Worktree,
    ) -> zed::Result<zed::Command> {
        if let Some(binary) = LspSettings::for_worktree(server_id.as_ref(), worktree)?.binary {
            if let Some(command) = binary.path {
                return Ok(zed::Command {
                    command,
                    args: binary.arguments.unwrap_or_else(|| vec!["--stdio".into()]),
                    env: worktree.shell_env(),
                });
            }
        }

        for (program, args) in [
            ("laminar-lsp", vec!["--stdio".into()]),
            ("laminar", vec!["lsp".into(), "--stdio".into()]),
        ] {
            if let Some(command) = worktree.which(program) {
                return Ok(zed::Command {
                    command,
                    args,
                    env: worktree.shell_env(),
                });
            }
        }

        Err(
            "Install laminar-lsp or laminar on PATH, or set lsp.laminar.binary.path in Zed."
                .into(),
        )
    }

    fn language_server_initialization_options(
        &mut self,
        server_id: &zed::LanguageServerId,
        worktree: &zed::Worktree,
    ) -> zed::Result<Option<zed::serde_json::Value>> {
        Ok(LspSettings::for_worktree(server_id.as_ref(), worktree)?.initialization_options)
    }

    fn language_server_workspace_configuration(
        &mut self,
        server_id: &zed::LanguageServerId,
        worktree: &zed::Worktree,
    ) -> zed::Result<Option<zed::serde_json::Value>> {
        Ok(LspSettings::for_worktree(server_id.as_ref(), worktree)?.settings)
    }
}

zed::register_extension!(LaminarExtension);
