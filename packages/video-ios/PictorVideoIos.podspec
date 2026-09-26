require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "PictorVideoIos"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.license      = package["license"]
  s.authors      = { "Pictor" => "https://github.com/pictor-sdk" }
  s.homepage     = "https://github.com/pictor-sdk/pictor"
  s.platforms    = { :ios => "15.1" }
  s.source       = { :git => "https://github.com/pictor-sdk/pictor.git", :tag => "#{s.version}" }

  s.source_files = "ios/**/*.{h,m,mm,swift}"
  s.frameworks   = "AVFoundation", "CoreVideo", "CoreMedia", "Photos"

  # React Native's codegen and TurboModule plumbing. `install_modules_dependencies`
  # is what wires the New Architecture pieces without this podspec having to
  # know their names — the same call every first-party module uses.
  if respond_to?(:install_modules_dependencies, true)
    install_modules_dependencies(s)
  else
    s.dependency "React-Core"
  end
end
