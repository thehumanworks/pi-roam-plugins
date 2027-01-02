{
  description = "Pi Roam plugins: Browser, Keep awake, Persistent reasoning, Scheduled tasks, Swarm and Workflows";

  # Pi Roam needs Node 26.15.1, and nixpkgs-unstable still has 26.15.0. Move this to nixpkgs-unstable once
  # `nix eval --raw github:NixOS/nixpkgs/nixpkgs-unstable#nodejs_26.version` says 26.15.1 or newer.
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/master";

  outputs =
    { nixpkgs, ... }:
    let
      inherit (nixpkgs) lib;
      plugins = [
        "browser"
        "keep-awake"
        "persistent-reasoning"
        "scheduled-tasks"
        "swarm"
        "workflows"
      ];
      eachSystem =
        f:
        lib.genAttrs [ "aarch64-darwin" "aarch64-linux" "x86_64-linux" ] (
          system: f nixpkgs.legacyPackages.${system}
        );

      forSystem =
        pkgs:
        let
          node = pkgs.nodejs_26;

          # The node_modules of the package.json in `root`, as its lock file pins them; no install script runs.
          nodeModules =
            root: npmSettings:
            pkgs.importNpmLock.buildNodeModules {
              nodejs = node;
              npmRoot = lib.fileset.toSource {
                inherit root;
                fileset = lib.fileset.unions [
                  (root + "/package.json")
                  (root + "/package-lock.json")
                ];
              };
              derivationArgs.env = {
                npm_config_ignore_scripts = "true";
                npm_config_legacy_peer_deps = "true";
              }
              // npmSettings;
            };

          # What the plugins are checked with: Pi Roam, TypeScript, Biome.
          tools = nodeModules ./. { };

          # One plugin's own dependencies, copied beside it: Pi refuses any found outside the plugin's folder.
          withOwnModules =
            name:
            lib.optionalString (builtins.pathExists (./. + "/${name}/package-lock.json")) ''
              cp -R ${
                nodeModules (./. + "/${name}") { npm_config_omit = "dev"; }
              }/node_modules ${name}/node_modules
              chmod -R u+w ${name}/node_modules
            '';

          source = lib.fileset.toSource {
            root = ./.;
            fileset = lib.fileset.intersection (lib.fileset.gitTracked ./.) (
              lib.fileset.unions (map (name: ./. + "/${name}") plugins)
            );
          };

          # A folder ready to add to a Pi: Plugins > Add plugin, or `pi-roam plugin install`.
          plugin =
            name:
            pkgs.runCommand "pi-roam-${name}" { } ''
              cp -R ${source}/${name} ${name}
              chmod -R u+w ${name}
              rm -rf ${name}/test ${name}/roam-test
              ${withOwnModules name}
              cp -R ${name} "$out"
            '';

          # Runs npm script `script` of plugin `name` on a copy of the sources.
          npmCheck =
            name: script:
            pkgs.runCommand "${name}-${script}"
              {
                nativeBuildInputs = [
                  node
                  pkgs.git
                ];
              }
              ''
                export HOME="$TMPDIR/home"
                mkdir "$HOME"
                # Bound esbuild threads when several independent Pi test servers start together.
                if [ "${name}" = workflows ]; then
                  export GOMAXPROCS=4
                  export NODE_COMPILE_CACHE="$TMPDIR/node-compile-cache"
                fi
                cp -R ${source} src
                chmod -R u+w src
                cd src
                # On Darwin, esbuild's resolver can spend minutes reading /nix/store
                # through the Roam test server's real path. Keep its packages local.
                ${
                  if script == "test" && pkgs.stdenv.hostPlatform.isDarwin then "cp -R" else "ln -s"
                } ${tools}/node_modules node_modules
                ${withOwnModules name}
                cd ${name}
                npm run ${script}
                touch "$out"
              '';

          # A command for the working tree: `nix run .#<name>`.
          command = name: text: {
            type = "app";
            program = lib.getExe (
              pkgs.writeShellApplication {
                inherit name text;
                runtimeInputs = [
                  node
                  pkgs.git
                ];
              }
            );
          };
          inEach = script: ''
            cd "$(git rev-parse --show-toplevel)"
            for plugin in ${lib.concatStringsSep " " plugins}; do
              (cd "$plugin" && npm run --silent ${script})
            done
          '';
        in
        {
          packages = lib.genAttrs plugins plugin;

          checks =
            lib.listToAttrs (
              lib.concatMap (
                name:
                map (script: lib.nameValuePair "${name}-${script}" (npmCheck name script)) [
                  "check"
                  "test"
                ]
              ) plugins
            )
            // {
              swarm-spec = pkgs.runCommand "swarm-spec" { nativeBuildInputs = [ pkgs.tlaplus ]; } ''
                export HOME="$TMPDIR/home"
                mkdir "$HOME"
                cp -R ${source}/swarm swarm
                chmod -R u+w swarm
                sh swarm/test/spec.sh
                touch "$out"
              '';
            };

          apps = {
            # Installs the pinned dependencies into the working tree.
            setup = command "setup" ''
              cd "$(git rev-parse --show-toplevel)"
              npm ci --ignore-scripts --no-audit --no-fund
              for plugin in scheduled-tasks swarm workflows; do
                (cd "$plugin" && npm ci --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund)
              done
            '';
            format = command "format" (inEach "format");
            check = command "check" (inEach "check");
            test = command "test" (inEach "test");
            # The tests, those in a real browser too: set CHROMIUM_BIN to a Chromium.
            test-browser = command "test-browser" ''
              : "''${CHROMIUM_BIN:?set it to the path of a Chromium}"
              export PI_ROAM_BROWSER_TESTS=1
              ${inEach "test"}
            '';
          };

          devShells.default = pkgs.mkShellNoCC {
            packages = [
              node
              pkgs.git
              pkgs.tlaplus
            ];
          };

          formatter = pkgs.nixfmt-tree;
        };
      outputsFor = eachSystem forSystem;
      output = name: lib.mapAttrs (_: outputs: outputs.${name}) outputsFor;
    in
    lib.genAttrs [ "packages" "checks" "apps" "devShells" "formatter" ] output;
}
