/** Shell profile update embedded in the Shell Installer. */
export const SHELL_INSTALLER_PATH = `
# Append one line to a shell profile. A profile that is a symbolic link keeps
# its link, because the shell opens the target of the link.
append_to_profile() {
  if [ -e "\$1" ] && [ ! -f "\$1" ]; then
    return 1
  fi
  separator=
  if [ -s "\$1" ]; then
    separator='
'
  fi
  # A new profile gets the usual file mode, not the private mode of this script.
  (
    umask 022
    printf '%s# Added by the 1667 installer\\n%s\\n' "\$separator" "\$2" >> "\$1"
  ) 2>/dev/null
}

# Make 1667 work in each new terminal, and report what changed. This runs after
# the installation is complete, so a profile that cannot change is not an error.
# AI_1667_SKIP_PATH_UPDATE=1 keeps the profiles as they are, the same as it does
# in the PowerShell Installer.
update_user_path() {
  root=\$1
  dry_run=\$2
  case ":\${PATH:-}:" in
    *":\$root:"*) return 0 ;;
  esac
  path_home=\${HOME:-}
  path_entry=\$root
  if [ -n "\$path_home" ]; then
    case "\$root" in
      "\$path_home"/*) path_entry="\\\$HOME/\${root#"\$path_home"/}" ;;
    esac
  fi
  path_line="export PATH=\\"\$path_entry:\\\$PATH\\""

  set --
  path_skip=\${AI_1667_SKIP_PATH_UPDATE:-}
  # These characters have a meaning in PATH or inside the quotes of the line.
  case "\$root" in
    *[:\\\$\\\`]*) path_skip=1 ;;
  esac
  if [ "\$INSTALL_ROOT_WAIVED" -eq 1 ]; then
    path_skip=1
  fi
  # With sudo, HOME can belong to another user. That user must own the profile.
  if [ "\$path_skip" != 1 ] && [ -d "\$path_home" ] \\
    && [ "\$(owner_uid "\$path_home" 2>/dev/null)" = "\$(id -u)" ]; then
    case "\${SHELL:-}" in
      */zsh)
        set -- "\${ZDOTDIR:-\$path_home}/.zshrc"
        ;;
      */bash)
        # A login shell reads only the first of these files. Do not create one
        # that hides another. Other terminals read .bashrc.
        path_login="\$path_home/.profile"
        for path_file in "\$path_home/.bash_login" "\$path_home/.bash_profile"; do
          if [ -e "\$path_file" ]; then path_login=\$path_file; fi
        done
        set -- "\$path_home/.bashrc" "\$path_login"
        ;;
    esac
  fi

  path_ready=\$#
  for path_file in "\$@"; do
    if grep -qxF "\$path_line" "\$path_file" 2>/dev/null; then
      continue
    elif [ "\$dry_run" -eq 1 ]; then
      printf 'dry-run: would add %s to PATH in %s\\n' "\$root" "\$path_file"
    elif append_to_profile "\$path_file" "\$path_line"; then
      printf 'Added %s to PATH in %s\\n' "\$root" "\$path_file"
    else
      path_ready=0
    fi
  done
  if [ "\$dry_run" -eq 1 ]; then
    return 0
  fi
  if [ "\$path_ready" -gt 0 ]; then
    printf 'Open a new terminal. Start 1667 with this command:\\n  %s\\n' "\$ACTIVE_FILE"
  else
    if [ "\$INSTALL_ROOT_WAIVED" -eq 1 ]; then
      printf 'This Installer did not change your shell profile, because another account could put programs in %s.\\n' "\$root"
    fi
    printf 'Add this directory to PATH:\\n  %s\\n' "\$path_line"
  fi
}
`;
